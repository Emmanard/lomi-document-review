import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLogger, fixturesDir, loadFieldConfig, type DocumentDetail, type DocumentListItem } from "@lomi/shared";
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
