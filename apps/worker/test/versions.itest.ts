import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDocument,
  createVersion,
  getDocumentDetail,
  getProgress,
  reviewValue,
  type PrismaClient,
} from "@lomi/db";
import { createTestDb, type TestDb } from "@lomi/db/testing";
import { PermanentError, parsePdfText, type RawFieldResult } from "@lomi/extraction";
import { FakeProvider } from "@lomi/extraction/testing";
import { fixturesDir } from "@lomi/shared";
import { processRun } from "../src/runner.js";
import { makeRunnerDeps } from "./harness.js";

let db: TestDb;
let prisma: PrismaClient;

beforeAll(async () => {
  db = await createTestDb("worker_versions");
  prisma = db.prisma;
});
beforeEach(async () => {
  await db.reset();
});
afterAll(async () => {
  await db.close();
});

const pdf = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(join(fixturesDir(), "documents", name)));

interface Answer {
  raw: string;
  normalized: string;
  evidence: string;
}
type Script = Record<string, Answer | null>;

const a = (raw: string, normalized: string, evidence: string): Answer => ({ raw, normalized, evidence });

/** Scripted model output for the real invoice fixtures; quotes are taken from the real text. */
const V1: Script = {
  invoice_number: a("INV-2025-0847", "INV-2025-0847", "Invoice Number: INV-2025-0847"),
  issue_date: a("2025-09-14", "2025-09-14", "Issue Date: 2025-09-14"),
  due_date: a("2025-10-14", "2025-10-14", "Due Date: 2025-10-14"),
  vendor_name: a("MERIDIAN OFFICE SUPPLIES LLC", "MERIDIAN OFFICE SUPPLIES LLC", "MERIDIAN OFFICE SUPPLIES LLC"),
  total_amount: a("$5,230.29", "5230.29", "Total Due: $5,230.29"),
};
const V2: Script = {
  ...V1,
  due_date: a("2025-11-13", "2025-11-13", "Due Date: 2025-11-13"),
  total_amount: a("$6,126.45", "6126.45", "Total Due: $6,126.45"),
};

const scripted = (script: Script): FakeProvider =>
  new FakeProvider((req) =>
    req.fields.map((f): RawFieldResult => {
      const s = script[f.field];
      return s
        ? { field: f.field, raw_value: s.raw, normalized_value: s.normalized, evidence: s.evidence, not_found_reason: null }
        : { field: f.field, raw_value: null, normalized_value: null, evidence: null, not_found_reason: "not in text" };
    }),
  );

const extract = async (runId: string, script: Script, workerId = "w"): Promise<string> =>
  processRun(makeRunnerDeps(prisma, scripted(script), { parseText: parsePdfText, workerId }), runId);

async function firstVersion(script: Script = V1) {
  const created = await createDocument(prisma, { type: "invoice", title: "inv", filename: "invoice-001.pdf", pdf: pdf("invoice-001.pdf") });
  if (!created) throw new Error("not created");
  expect(await extract(created.runId, script)).toBe("extracted");
  return created;
}

const valueId = async (versionId: string, field: string): Promise<string> =>
  (await prisma.extractedValue.findUniqueOrThrow({ where: { versionId_field: { versionId, field } } })).id;

const uploadV2 = async (documentId: string, file = "invoice-001.v2.pdf") => createVersion(prisma, documentId, file, pdf(file));

const byField = async (documentId: string, version?: number) => {
  const d = await getDocumentDetail(prisma, documentId, version);
  return { detail: d, v: Object.fromEntries(d.values.map((x) => [x.field, x])) };
};

describe("invoice v1 reviewed, then v2 uploaded", () => {
  it("carries exactly three reviews over and leaves two pending, with previous values and reviews", async () => {
    const v1 = await firstVersion();
    // v1 has no base: nothing is linked or carried.
    expect(await prisma.extractedValue.count({ where: { versionId: v1.versionId, previousValueId: { not: null } } })).toBe(0);

    await reviewValue(prisma, await valueId(v1.versionId, "invoice_number"), { action: "approved" });
    await reviewValue(prisma, await valueId(v1.versionId, "issue_date"), { action: "approved" });
    await reviewValue(prisma, await valueId(v1.versionId, "vendor_name"), { action: "corrected", correctedValue: "Meridian Office Supplies LLC", note: "title case" });
    await reviewValue(prisma, await valueId(v1.versionId, "due_date"), { action: "approved", note: "checked" });
    await reviewValue(prisma, await valueId(v1.versionId, "total_amount"), { action: "corrected", correctedValue: "5230.30", note: "rounding" });

    const v2 = await uploadV2(v1.documentId);
    expect(v2.versionNumber).toBe(2);
    expect(await extract(v2.runId, V2)).toBe("extracted");

    const { detail, v } = await byField(v1.documentId);
    expect(detail.version.number).toBe(2);
    const carried = ["invoice_number", "issue_date", "vendor_name"];
    const pending = ["due_date", "total_amount"];
    for (const f of carried) expect(v[f]?.status, f).toBe("carried_over");
    for (const f of pending) expect(v[f]?.status, f).toBe("pending");

    expect(await getProgress(prisma, v1.documentId)).toEqual({ pending: 2, approved: 0, corrected: 0, carriedOver: 3, total: 5 });

    // A corrected review is carried with its corrected value and note intact.
    expect(v["vendor_name"]).toMatchObject({
      value: "MERIDIAN OFFICE SUPPLIES LLC",
      effectiveValue: "Meridian Office Supplies LLC",
      review: { action: "corrected", correctedValue: "Meridian Office Supplies LLC", note: "title case", carriedFrom: 1 },
    });
    expect(v["invoice_number"]?.review).toMatchObject({ action: "approved", carriedFrom: 1 });

    // Changed values show the previous value and its review.
    expect(v["due_date"]).toMatchObject({
      value: "2025-11-13",
      review: null,
      previous: { value: "2025-10-14", version: 1, review: { action: "approved", note: "checked" } },
    });
    expect(v["total_amount"]).toMatchObject({
      value: "6126.45",
      effectiveValue: "6126.45",
      previous: { value: "5230.29", version: 1, review: { action: "corrected", correctedValue: "5230.30" } },
    });

    // Every v2 value points at its v1 counterpart; carried reviews point at the v1 reviews.
    const links = await prisma.extractedValue.findMany({ where: { versionId: v2.versionId }, include: { previous: true } });
    expect(links).toHaveLength(5);
    for (const l of links) expect(l.previous?.versionId, l.field).toBe(v1.versionId);
    const carriedRows = await prisma.review.findMany({ where: { carriedFromReviewId: { not: null } }, include: { carriedFrom: true, value: true } });
    expect(carriedRows).toHaveLength(3);
    for (const r of carriedRows) {
      expect(r.value.versionId).toBe(v2.versionId);
      expect(r.carriedFrom?.valueId).toBe(r.value.previousValueId);
    }
    expect(await prisma.review.count()).toBe(8);
  });

  it("keeps v1 readable, with its own text, values and reviews, after v2 exists", async () => {
    const v1 = await firstVersion();
    await reviewValue(prisma, await valueId(v1.versionId, "due_date"), { action: "approved" });
    const before = await byField(v1.documentId, 1);
    const v2 = await uploadV2(v1.documentId);
    await extract(v2.runId, V2);

    const { detail, v } = await byField(v1.documentId, 1);
    expect(detail.currentVersion).toBe(2);
    expect(detail.version).toMatchObject({ number: 1, status: "extracted", canRetry: false });
    expect(detail.versions.map((x) => x.number)).toEqual([1, 2]);
    expect(detail.text).toBe(await parsePdfText(pdf("invoice-001.pdf")));
    expect(detail.text).toContain("Due Date: 2025-10-14");
    expect(detail.text).not.toContain("REVISED");
    expect(v["due_date"]).toMatchObject({ value: "2025-10-14", status: "approved" });
    expect(detail.values).toEqual(before.detail.values);

    const cur = await byField(v1.documentId);
    expect(cur.detail.text).toContain("INVOICE (REVISED)");
    expect(cur.detail.text).toContain("Due Date: 2025-11-13");
    // v1's stored evidence offsets still point into v1's own text.
    for (const x of detail.values) expect(detail.text?.slice(x.evidenceStart ?? 0, x.evidenceEnd ?? 0)).toBe(x.evidence);
    for (const x of cur.detail.values) expect(cur.detail.text?.slice(x.evidenceStart ?? 0, x.evidenceEnd ?? 0)).toBe(x.evidence);
  });

  it("creates no duplicate values or carried reviews when v2 is executed twice", async () => {
    const v1 = await firstVersion();
    for (const f of ["invoice_number", "issue_date", "vendor_name"]) {
      await reviewValue(prisma, await valueId(v1.versionId, f), { action: "approved" });
    }
    const v2 = await uploadV2(v1.documentId);
    await extract(v2.runId, V2);
    const reviewsBefore = await prisma.review.count();
    const valuesBefore = await prisma.extractedValue.findMany({ where: { versionId: v2.versionId }, orderBy: { field: "asc" } });

    await prisma.$executeRaw`UPDATE extraction_runs SET status = 'queued', available_at = now() WHERE id = ${v2.runId}::uuid`;
    expect(await extract(v2.runId, V2)).toBe("extracted");

    expect(await prisma.review.count()).toBe(reviewsBefore);
    const valuesAfter = await prisma.extractedValue.findMany({ where: { versionId: v2.versionId }, orderBy: { field: "asc" } });
    expect(valuesAfter.map((x) => x.id)).toEqual(valuesBefore.map((x) => x.id));
    expect(valuesAfter.every((x) => x.previousValueId !== null)).toBe(true);
  });
});

describe("evidence variance between versions", () => {
  // The revised invoice quotes the issue date twice: on the issue line and in the "supersedes" sentence.
  it.each([
    ["label-inclusive then label-inclusive", "Issue Date: 2025-09-14", "Issue Date: 2025-09-14"],
    ["bare then label-inclusive", "2025-09-14", "Issue Date: 2025-09-14"],
    ["label-inclusive then bare (the date occurs twice in v2)", "Issue Date: 2025-09-14", "2025-09-14"],
    ["bare then bare (the date occurs twice in v2)", "2025-09-14", "2025-09-14"],
  ])("still carries issue_date over: %s", async (_name, oldQuote, newQuote) => {
    const v1 = await firstVersion({ ...V1, issue_date: a("2025-09-14", "2025-09-14", oldQuote) });
    await reviewValue(prisma, await valueId(v1.versionId, "issue_date"), { action: "approved" });
    const v2 = await uploadV2(v1.documentId);
    await extract(v2.runId, { ...V2, issue_date: a("2025-09-14", "2025-09-14", newQuote) });

    const { v } = await byField(v1.documentId);
    expect(v["issue_date"]?.status).toBe("carried_over");
    expect(v["issue_date"]?.evidence).toBe(newQuote);
  });

  it("sends a value back to pending when its old quote no longer occurs, showing the previous value and review", async () => {
    const wide = "Issue Date: 2025-09-14\nDue Date: 2025-10-14"; // v1 quote spans a line that changes in v2
    const v1 = await firstVersion({ ...V1, issue_date: a("2025-09-14", "2025-09-14", wide) });
    await reviewValue(prisma, await valueId(v1.versionId, "issue_date"), { action: "approved", note: "ok" });
    const v2 = await uploadV2(v1.documentId);
    await extract(v2.runId, V2);

    const { v } = await byField(v1.documentId);
    expect(v["issue_date"]).toMatchObject({
      value: "2025-09-14",
      status: "pending",
      previous: { value: "2025-09-14", version: 1, review: { action: "approved", note: "ok" } },
    });
  });

  it("does not carry a review whose value is unchanged only after the reviewer's correction", async () => {
    const v1 = await firstVersion();
    // The reviewer corrected the due date to the value v2 will extract; the ORIGINAL values differ, so it must not carry.
    await reviewValue(prisma, await valueId(v1.versionId, "due_date"), { action: "corrected", correctedValue: "2025-11-13" });
    const v2 = await uploadV2(v1.documentId);
    await extract(v2.runId, V2);
    const { v } = await byField(v1.documentId);
    expect(v["due_date"]).toMatchObject({ status: "pending", value: "2025-11-13", previous: { value: "2025-10-14", review: { correctedValue: "2025-11-13" } } });
  });
});

describe("gaps never carry", () => {
  it("does not carry a review onto a value whose old version was a gap, nor onto a new gap", async () => {
    const v1 = await firstVersion({ ...V1, vendor_name: null });
    const oldGap = await prisma.extractedValue.findUniqueOrThrow({ where: { id: await valueId(v1.versionId, "vendor_name") } });
    expect(oldGap).toMatchObject({ value: null, gapReason: "not in text" });
    await reviewValue(prisma, oldGap.id, { action: "corrected", correctedValue: "Meridian Office Supplies LLC" });
    await reviewValue(prisma, await valueId(v1.versionId, "invoice_number"), { action: "approved" });

    const v2 = await uploadV2(v1.documentId);
    await extract(v2.runId, { ...V2, invoice_number: null });

    const { v } = await byField(v1.documentId);
    // Old gap, new real value: pending, with the old (gap) review shown as previous.
    expect(v["vendor_name"]).toMatchObject({
      status: "pending",
      value: "MERIDIAN OFFICE SUPPLIES LLC",
      previous: { value: null, version: 1, review: { action: "corrected", correctedValue: "Meridian Office Supplies LLC" } },
    });
    // Old real value, new gap: pending gap, with the old value and review shown as previous.
    expect(v["invoice_number"]).toMatchObject({
      status: "pending",
      value: null,
      gapReason: "not in text",
      previous: { value: "INV-2025-0847", version: 1, review: { action: "approved" } },
    });
    expect(await prisma.review.count({ where: { carriedFromReviewId: { not: null } } })).toBe(0);
  });
});

describe("choosing the base version", () => {
  it("uses the latest earlier version that was extracted, skipping a failed one", async () => {
    const v1 = await firstVersion();
    await reviewValue(prisma, await valueId(v1.versionId, "invoice_number"), { action: "approved" });

    const v2 = await uploadV2(v1.documentId);
    const failing = new FakeProvider(() => {
      throw new PermanentError("provider rejected the request");
    });
    expect(await processRun(makeRunnerDeps(prisma, failing, { parseText: parsePdfText }), v2.runId)).toBe("failed");

    const v3 = await uploadV2(v1.documentId); // allowed: the current version failed
    expect(v3.versionNumber).toBe(3);
    expect(await extract(v3.runId, V2)).toBe("extracted");

    const { v } = await byField(v1.documentId);
    expect(v["invoice_number"]).toMatchObject({ status: "carried_over", previous: { version: 1 }, review: { carriedFrom: 1 } });
  });

  it("chains through consecutive versions: v3 carries the review that v2 carried", async () => {
    const v1 = await firstVersion();
    for (const f of ["invoice_number", "issue_date", "vendor_name"]) {
      await reviewValue(prisma, await valueId(v1.versionId, f), { action: "approved" });
    }
    const v2 = await uploadV2(v1.documentId);
    await extract(v2.runId, V2);
    const v3 = await uploadV2(v1.documentId);
    await extract(v3.runId, V2);

    const { v } = await byField(v1.documentId);
    expect(v["invoice_number"]).toMatchObject({ status: "carried_over", previous: { version: 2 }, review: { carriedFrom: 2 } });
    // v2's two pending values had no review, so there is nothing to carry for them.
    expect(v["due_date"]?.status).toBe("pending");
    expect(await getProgress(prisma, v1.documentId)).toEqual({ pending: 2, approved: 0, corrected: 0, carriedOver: 3, total: 5 });
  });

  it("has no base, and so no previous values, when the earlier version never extracted", async () => {
    const created = await createDocument(prisma, { type: "invoice", title: "inv", filename: "invoice-001.pdf", pdf: pdf("invoice-001.pdf") });
    if (!created) throw new Error("not created");
    await prisma.$executeRaw`UPDATE extraction_runs SET status = 'failed', last_error = 'x' WHERE id = ${created.runId}::uuid`;
    const v2 = await uploadV2(created.documentId);
    await extract(v2.runId, V2);
    expect(await prisma.extractedValue.count({ where: { versionId: v2.versionId, previousValueId: { not: null } } })).toBe(0);
    expect(await prisma.review.count()).toBe(0);
  });
});
