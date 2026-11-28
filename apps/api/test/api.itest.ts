import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createLogger,
  fixturesDir,
  loadFieldConfig,
  type DocumentDetail,
  type DocumentListItem,
  type ProgressCounts,
  type RetryResponse,
  type ValueView,
} from "@lomi/shared";
import { createTestDb, type TestDb } from "@lomi/db/testing";
import { createApp } from "../src/app.js";

let db: TestDb;
let server: Server;
let base: string;
let enqueued: string[] = [];
let enqueueImpl: (id: string) => Promise<void>;

const fixture = (name: string): Buffer => readFileSync(join(fixturesDir(), "documents", name));

beforeAll(async () => {
  db = await createTestDb("api");
  const app = createApp({
    prisma: db.prisma,
    fieldConfig: loadFieldConfig(),
    enqueue: (id) => enqueueImpl(id),
    logger: createLogger("error"),
    maxAttempts: 3,
  });
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
  await db.reset();
  enqueued = [];
  enqueueImpl = async (id) => {
    enqueued.push(id);
  };
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

function form(fields: Record<string, string>, file?: { data: Uint8Array<ArrayBuffer> | Buffer; name: string; type: string }): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  if (file) f.set("file", new Blob([new Uint8Array(file.data)], { type: file.type }), file.name);
  return f;
}
const post = (path: string, body: FormData) => fetch(`${base}${path}`, { method: "POST", body });
const uploadInvoice = (name = "invoice-001.pdf") =>
  post("/documents", form({ type: "invoice" }, { data: fixture(name), name, type: "application/pdf" }));

interface UploadBody { documentId: string; versionId: string; versionNumber: number; status: string }

describe("POST /documents", () => {
  it("returns 202 immediately with a queued run and enqueues it", async () => {
    // No worker exists in this test: a 202 proves the upload never waits for extraction.
    const started = Date.now();
    const res = await uploadInvoice();
    expect(res.status).toBe(202);
    expect(Date.now() - started).toBeLessThan(2000);
    const body = (await res.json()) as UploadBody;
    expect(body).toMatchObject({ versionNumber: 1, status: "queued" });
    expect(body.documentId).toMatch(/^doc-/);

    const run = await db.prisma.extractionRun.findUniqueOrThrow({ where: { versionId: body.versionId } });
    expect(run.status).toBe("queued");
    expect(run.attemptLimit).toBe(3); // the injected MAX_ATTEMPTS, not the column default
    expect(enqueued).toEqual([run.id]);
  });

  it("still returns 202 when enqueueing fails (the reconciler is the safety net)", async () => {
    enqueueImpl = () => Promise.reject(new Error("redis down"));
    const res = await uploadInvoice();
    expect(res.status).toBe(202);
  });

  it("still returns 202 when enqueueing hangs", async () => {
    enqueueImpl = () => new Promise(() => undefined);
    const started = Date.now();
    const res = await uploadInvoice();
    expect(res.status).toBe(202);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("rejects bad input with JSON errors", async () => {
    const pdf = { data: fixture("invoice-001.pdf"), name: "a.pdf", type: "application/pdf" };
    const badType = await post("/documents", form({ type: "memo" }, pdf));
    expect(badType.status).toBe(400);
    expect(await badType.json()).toMatchObject({ error: "VALIDATION_ERROR" });

    const noFile = await post("/documents", form({ type: "invoice" }));
    expect(noFile.status).toBe(400);

    const wrongMime = await post("/documents", form({ type: "invoice" }, { ...pdf, type: "text/plain" }));
    expect(wrongMime.status).toBe(415);

    const notPdf = await post("/documents", form({ type: "invoice" }, { data: Buffer.from("hello world"), name: "a.pdf", type: "application/pdf" }));
    expect(notPdf.status).toBe(415);
    expect(await notPdf.json()).toMatchObject({ error: "INVALID_FILE" });
  });

  it("rejects files over 10 MB", async () => {
    const big = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(10 * 1024 * 1024)]);
    const res = await post("/documents", form({ type: "invoice" }, { data: big, name: "big.pdf", type: "application/pdf" }));
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: "FILE_TOO_LARGE" });
  });
});

describe("POST /documents/:id/versions", () => {
  it("returns 409 while the current version is queued", async () => {
    const { documentId } = (await (await uploadInvoice()).json()) as UploadBody;
    const res = await post(`/documents/${documentId}/versions`, form({}, { data: fixture("invoice-001.v2.pdf"), name: "v2.pdf", type: "application/pdf" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "EXTRACTION_IN_PROGRESS" });
  });

  it("returns 404 for an unknown document", async () => {
    const res = await post("/documents/doc-nope/versions", form({}, { data: fixture("invoice-001.v2.pdf"), name: "v2.pdf", type: "application/pdf" }));
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: "NOT_FOUND" });
  });

  it("with two simultaneous uploads creates exactly one new version and one 409", async () => {
    const { documentId, versionId } = (await (await uploadInvoice()).json()) as UploadBody;
    await db.prisma.$executeRaw`UPDATE extraction_runs SET status = 'extracted' WHERE version_id = ${versionId}::uuid`;

    const v2 = () => post(`/documents/${documentId}/versions`, form({}, { data: fixture("invoice-001.v2.pdf"), name: "v2.pdf", type: "application/pdf" }));
    const results = await Promise.all([v2(), v2()]);
    expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
    expect(await db.prisma.documentVersion.count({ where: { documentId } })).toBe(2);

    const detail = (await (await fetch(`${base}/documents/${documentId}`)).json()) as DocumentDetail;
    expect(detail.currentVersion).toBe(2);
    expect(detail.versions.map((v) => v.number)).toEqual([1, 2]);
  });

  it("accepts a new version when the current one failed", async () => {
    const { documentId, versionId } = (await (await uploadInvoice()).json()) as UploadBody;
    await db.prisma.$executeRaw`UPDATE extraction_runs SET status = 'failed', last_error = 'boom' WHERE version_id = ${versionId}::uuid`;
    const res = await post(`/documents/${documentId}/versions`, form({}, { data: fixture("invoice-001.v2.pdf"), name: "v2.pdf", type: "application/pdf" }));
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ versionNumber: 2 });
  });
});

describe("reads", () => {
  it("lists documents with status, version and progress", async () => {
    await uploadInvoice();
    const list = (await (await fetch(`${base}/documents`)).json()) as DocumentListItem[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      type: "invoice",
      currentVersion: 1,
      status: "queued",
      progress: { pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: 0 },
      lastError: null,
    });
  });

  it("returns detail with derived value fields, ordered by the configured field order", async () => {
    const { documentId, versionId } = (await (await uploadInvoice()).json()) as UploadBody;
    await db.prisma.extractedValue.createMany({
      data: [
        { versionId, field: "total_amount", fieldType: "money", value: "1.00", rawValue: "1.00", evidence: "Total: 1.00" },
        { versionId, field: "invoice_number", fieldType: "string", gapReason: "not in text" },
      ],
    });
    const detail = (await (await fetch(`${base}/documents/${documentId}`)).json()) as DocumentDetail;
    expect(detail.values.map((v) => v.field)).toEqual(["invoice_number", "total_amount"]);
    expect(detail.values[0]).toMatchObject({ status: "pending", gapReason: "not in text", value: null, review: null, previous: null });
    expect(detail.values[1]).toMatchObject({ status: "pending", effectiveValue: "1.00" });
    expect(detail.version).toMatchObject({ number: 1, status: "queued", canRetry: false });
  });

  it("serves each version's own text and values after a newer version exists", async () => {
    const { documentId, versionId } = (await (await uploadInvoice()).json()) as UploadBody;
    await db.prisma.$executeRaw`UPDATE document_versions SET parsed_text = 'text of v1' WHERE id = ${versionId}::uuid`;
    await db.prisma.extractedValue.create({ data: { versionId, field: "invoice_number", fieldType: "string", gapReason: "x" } });
    await db.prisma.$executeRaw`UPDATE extraction_runs SET status = 'extracted' WHERE version_id = ${versionId}::uuid`;
    await post(`/documents/${documentId}/versions`, form({}, { data: fixture("invoice-001.v2.pdf"), name: "v2.pdf", type: "application/pdf" }));

    const v1 = (await (await fetch(`${base}/documents/${documentId}?version=1`)).json()) as DocumentDetail;
    expect(v1.text).toBe("text of v1");
    expect(v1.values).toHaveLength(1);
    expect(v1.version.number).toBe(1);
    expect(v1.currentVersion).toBe(2);

    const cur = (await (await fetch(`${base}/documents/${documentId}`)).json()) as DocumentDetail;
    expect(cur.version.number).toBe(2);
    expect(cur.values).toHaveLength(0);
    expect(cur.text).toBeNull();
  });

  it("flags a failed current version as retryable and shows its error", async () => {
    const { documentId, versionId } = (await (await uploadInvoice()).json()) as UploadBody;
    await db.prisma.$executeRaw`UPDATE extraction_runs SET status = 'failed', last_error = 'LLM_API_KEY is not set' WHERE version_id = ${versionId}::uuid`;
    const detail = (await (await fetch(`${base}/documents/${documentId}`)).json()) as DocumentDetail;
    expect(detail.version).toMatchObject({ status: "failed", lastError: "LLM_API_KEY is not set", canRetry: true });
    const list = (await (await fetch(`${base}/documents`)).json()) as DocumentListItem[];
    expect(list[0]).toMatchObject({ status: "failed", lastError: "LLM_API_KEY is not set" });
  });

  it("returns 404 JSON for unknown documents, versions and routes; healthz works", async () => {
    expect((await fetch(`${base}/documents/doc-nope`)).status).toBe(404);
    const { documentId } = (await (await uploadInvoice()).json()) as UploadBody;
    expect((await fetch(`${base}/documents/${documentId}?version=9`)).status).toBe(404);
    expect((await fetch(`${base}/documents/${documentId}?version=abc`)).status).toBe(400);
    const unknown = await fetch(`${base}/nope`);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: "NOT_FOUND" });
    expect(await (await fetch(`${base}/healthz`)).json()).toEqual({ status: "ok" });
  });
});

// ---------------------------------------------------------------------------------------------
// Phase 3: review, progress, retry
// ---------------------------------------------------------------------------------------------

const json = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** An invoice whose run is extracted, with two real values and one gap. */
async function seedExtracted(): Promise<{ documentId: string; versionId: string; due: string; total: string; gap: string }> {
  const { documentId, versionId } = (await (await uploadInvoice()).json()) as UploadBody;
  await db.prisma.$executeRaw`UPDATE extraction_runs SET status = 'extracted' WHERE version_id = ${versionId}::uuid`;
  const mk = (field: string, extra: object) =>
    db.prisma.extractedValue.create({ data: { versionId, field, fieldType: "string", ...extra }, select: { id: true } });
  const due = await mk("due_date", { value: "2025-10-14", rawValue: "2025-10-14", evidence: "Due Date: 2025-10-14" });
  const total = await mk("total_amount", { value: "5230.29", rawValue: "$5,230.29", evidence: "Total Due: $5,230.29" });
  const gap = await mk("vendor_name", { gapReason: "not in text" });
  return { documentId, versionId, due: due.id, total: total.id, gap: gap.id };
}

describe("POST /values/:id/review", () => {
  it("approves a value as-is", async () => {
    const s = await seedExtracted();
    const res = await json(`/values/${s.due}/review`, { action: "approve", note: "looks right" });
    expect(res.status).toBe(200);
    const v = (await res.json()) as ValueView;
    expect(v).toMatchObject({ id: s.due, status: "approved", effectiveValue: "2025-10-14", value: "2025-10-14" });
    expect(v.review).toMatchObject({ action: "approved", correctedValue: null, note: "looks right", carriedFrom: null });
  });

  it("corrects a value: the extracted value is untouched and the effective value is the correction", async () => {
    const s = await seedExtracted();
    const res = await json(`/values/${s.total}/review`, { action: "correct", value: "5230.30", note: "typo on invoice" });
    const v = (await res.json()) as ValueView;
    expect(v).toMatchObject({ status: "corrected", value: "5230.29", effectiveValue: "5230.30" });
    expect(v.review).toMatchObject({ action: "corrected", correctedValue: "5230.30", note: "typo on invoice" });
    const row = await db.prisma.extractedValue.findUniqueOrThrow({ where: { id: s.total } });
    expect(row.value).toBe("5230.29");
  });

  it("requires a non-empty value to correct, and the note stays optional", async () => {
    const s = await seedExtracted();
    for (const body of [{ action: "correct" }, { action: "correct", value: "   " }, { action: "correct", value: "", note: "x" }]) {
      const res = await json(`/values/${s.due}/review`, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "VALIDATION_ERROR" });
    }
    expect((await json(`/values/${s.due}/review`, { action: "correct", value: "2025-10-15" })).status).toBe(200);
    expect(await db.prisma.review.count({ where: { valueId: s.due } })).toBe(1);
  });

  it("rejects an unknown action and malformed bodies", async () => {
    const s = await seedExtracted();
    expect((await json(`/values/${s.due}/review`, { action: "reject" })).status).toBe(400);
    expect((await json(`/values/${s.due}/review`, {})).status).toBe(400);
    const bad = await fetch(`${base}/values/${s.due}/review`, { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "VALIDATION_ERROR" });
  });

  it("works on a gap: a correction supplies a value with no evidence", async () => {
    const s = await seedExtracted();
    const v = (await (await json(`/values/${s.gap}/review`, { action: "correct", value: "Meridian Office Supplies LLC" })).json()) as ValueView;
    expect(v).toMatchObject({ status: "corrected", value: null, evidence: null, effectiveValue: "Meridian Office Supplies LLC", gapReason: "not in text" });
  });

  it("lets a gap be approved as confirmed missing (no effective value)", async () => {
    const s = await seedExtracted();
    const v = (await (await json(`/values/${s.gap}/review`, { action: "approve" })).json()) as ValueView;
    expect(v).toMatchObject({ status: "approved", effectiveValue: null });
  });

  it("is append-only: the latest review wins and every review is kept", async () => {
    const s = await seedExtracted();
    await json(`/values/${s.due}/review`, { action: "approve" });
    const v = (await (await json(`/values/${s.due}/review`, { action: "correct", value: "2025-12-01" })).json()) as ValueView;
    expect(v).toMatchObject({ status: "corrected", effectiveValue: "2025-12-01" });
    expect(await db.prisma.review.count({ where: { valueId: s.due } })).toBe(2);
    const again = (await (await json(`/values/${s.due}/review`, { action: "approve" })).json()) as ValueView;
    expect(again).toMatchObject({ status: "approved", effectiveValue: "2025-10-14" });
  });

  it("rejects reviews of values of an older version with 409 VERSION_NOT_CURRENT, while older versions stay readable", async () => {
    const s = await seedExtracted();
    await json(`/values/${s.due}/review`, { action: "approve" });
    const v2 = await post(`/documents/${s.documentId}/versions`, form({}, { data: fixture("invoice-001.v2.pdf"), name: "v2.pdf", type: "application/pdf" }));
    expect(v2.status).toBe(202);

    const res = await json(`/values/${s.due}/review`, { action: "approve" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "VERSION_NOT_CURRENT" });

    const old = (await (await fetch(`${base}/documents/${s.documentId}?version=1`)).json()) as DocumentDetail;
    expect(old.values.find((x) => x.id === s.due)).toMatchObject({ status: "approved" });
  });

  it("returns 404 for an unknown value and 400 for a malformed id", async () => {
    expect((await json("/values/00000000-0000-4000-8000-000000000000/review", { action: "approve" })).status).toBe(404);
    expect((await json("/values/not-a-uuid/review", { action: "approve" })).status).toBe(400);
  });
});

describe("GET /documents/:id/progress", () => {
  it("reports mutually exclusive buckets that sum to the total", async () => {
    const s = await seedExtracted();
    let p = (await (await fetch(`${base}/documents/${s.documentId}/progress`)).json()) as ProgressCounts;
    expect(p).toEqual({ pending: 3, approved: 0, corrected: 0, carriedOver: 0, total: 3 });

    await json(`/values/${s.due}/review`, { action: "approve" });
    await json(`/values/${s.total}/review`, { action: "correct", value: "1.00" });
    p = (await (await fetch(`${base}/documents/${s.documentId}/progress`)).json()) as ProgressCounts;
    expect(p).toEqual({ pending: 1, approved: 1, corrected: 1, carriedOver: 0, total: 3 });
    expect(p.pending + p.approved + p.corrected + p.carriedOver).toBe(p.total);
  });

  it("counts a carried review as carried over, and a fresh review on top as approved", async () => {
    const s = await seedExtracted();
    const r1 = await db.prisma.review.create({ data: { valueId: s.due, action: "approved" } });
    const v2 = await db.prisma.documentVersion.create({ data: { documentId: s.documentId, versionNumber: 2, filename: "v2.pdf", pdf: new Uint8Array(Buffer.from("%PDF-1.4")) } });
    await db.prisma.extractionRun.create({ data: { versionId: v2.id, status: "extracted" } });
    await db.prisma.document.update({ where: { id: s.documentId }, data: { currentVersionId: v2.id } });
    const carriedValue = await db.prisma.extractedValue.create({ data: { versionId: v2.id, field: "due_date", fieldType: "date", value: "2025-10-14", previousValueId: s.due } });
    await db.prisma.extractedValue.create({ data: { versionId: v2.id, field: "total_amount", fieldType: "money", value: "9.00" } });
    await db.prisma.review.create({ data: { valueId: carriedValue.id, action: "approved", carriedFromReviewId: r1.id } });

    let p = (await (await fetch(`${base}/documents/${s.documentId}/progress`)).json()) as ProgressCounts;
    expect(p).toEqual({ pending: 1, approved: 0, corrected: 0, carriedOver: 1, total: 2 });

    await json(`/values/${carriedValue.id}/review`, { action: "approve" });
    p = (await (await fetch(`${base}/documents/${s.documentId}/progress`)).json()) as ProgressCounts;
    expect(p).toEqual({ pending: 1, approved: 1, corrected: 0, carriedOver: 0, total: 2 });

    const v1 = (await (await fetch(`${base}/documents/${s.documentId}/progress?version=1`)).json()) as ProgressCounts;
    expect(v1.total).toBe(3);
  });

  it("is all zeros before extraction, and 404 for unknown documents or versions", async () => {
    const { documentId } = (await (await uploadInvoice()).json()) as UploadBody;
    expect(await (await fetch(`${base}/documents/${documentId}/progress`)).json()).toEqual({ pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: 0 });
    expect((await fetch(`${base}/documents/${documentId}/progress?version=7`)).status).toBe(404);
    expect((await fetch(`${base}/documents/doc-nope/progress`)).status).toBe(404);
  });
});

describe("POST /documents/:id/retry", () => {
  const runOf = (versionId: string) => db.prisma.extractionRun.findUniqueOrThrow({ where: { versionId } });

  it("requeues a failed run: extends the attempt budget, keeps attempt monotonic, and enqueues", async () => {
    const { documentId, versionId } = (await (await uploadInvoice()).json()) as UploadBody;
    await db.prisma.$executeRaw`UPDATE extraction_runs SET status = 'failed', attempt = 3, attempt_limit = 3, last_error = 'boom' WHERE version_id = ${versionId}::uuid`;
    enqueued = [];
    const res = await fetch(`${base}/documents/${documentId}/retry`, { method: "POST" });
    expect(res.status).toBe(200);
    expect((await res.json()) as RetryResponse).toMatchObject({ documentId, versionId, versionNumber: 1, status: "queued" });
    const run = await runOf(versionId);
    expect(run).toMatchObject({ status: "queued", attempt: 3, attemptLimit: 6, lastError: "boom" });
    expect(enqueued).toEqual([run.id]);
  });

  it("is a no-op returning 200 when the version is already extracted", async () => {
    const s = await seedExtracted();
    enqueued = [];
    const res = await fetch(`${base}/documents/${s.documentId}/retry`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "extracted" });
    expect((await runOf(s.versionId)).status).toBe("extracted");
    expect(enqueued).toEqual([]);
  });

  it("rejects a retry while the run is queued or extracting", async () => {
    const { documentId, versionId } = (await (await uploadInvoice()).json()) as UploadBody;
    for (const status of ["queued", "extracting"]) {
      await db.prisma.$executeRawUnsafe(`UPDATE extraction_runs SET status = '${status}' WHERE version_id = '${versionId}'`);
      const res = await fetch(`${base}/documents/${documentId}/retry`, { method: "POST" });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: "RETRY_NOT_ALLOWED" });
    }
  });

  it("requeues once when two retries race", async () => {
    const { documentId, versionId } = (await (await uploadInvoice()).json()) as UploadBody;
    await db.prisma.$executeRaw`UPDATE extraction_runs SET status = 'failed', attempt = 1 WHERE version_id = ${versionId}::uuid`;
    const calls = await Promise.all([1, 2].map(() => fetch(`${base}/documents/${documentId}/retry`, { method: "POST" })));
    expect(calls.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await runOf(versionId)).attemptLimit).toBe(4);
  });

  it("returns 404 for an unknown document", async () => {
    expect((await fetch(`${base}/documents/doc-nope/retry`, { method: "POST" })).status).toBe(404);
  });
});
