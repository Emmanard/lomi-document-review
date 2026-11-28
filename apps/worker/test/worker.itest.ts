import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { claimRun, createDocument, type PrismaClient } from "@lomi/db";
import { fixturesDir } from "@lomi/shared";
import { createTestDb, type TestDb } from "@lomi/db/testing";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GAP_EVIDENCE, TransientError, createProvider, parsePdfText, type RawFieldResult } from "@lomi/extraction";
import { FakeProvider, deferred, foundFields } from "@lomi/extraction/testing";
import { recoverOnBoot } from "../src/boot.js";
import { bootSweep, reconcileOnce } from "../src/reconciler.js";
import { processRun } from "../src/runner.js";
import {
  INVOICE_TEXT,
  INVOICE_VALUES,
  createStack,
  flushRedis,
  makeRunnerDeps,
  newInvoice,
  waitFor,
  type Stack,
} from "./harness.js";

let db: TestDb;
let prisma: PrismaClient;
let stack: Stack | null = null;

const okProvider = () => new FakeProvider((req) => foundFields(req, INVOICE_VALUES));
const run = (runId: string) => prisma.extractionRun.findUniqueOrThrow({ where: { id: runId } });
const status = async (runId: string) => (await run(runId)).status;
const waitStatus = (runId: string, want: string, ms = 20000) =>
  waitFor(async () => ((await status(runId)) === want ? true : null), ms);

beforeAll(async () => {
  db = await createTestDb("worker");
  prisma = db.prisma;
});
beforeEach(async () => {
  await db.reset();
  await flushRedis();
});
afterEach(async () => {
  await stack?.stop();
  stack = null;
});
afterAll(async () => {
  await db.close();
});

describe("processRun", () => {
  it("extracts a queued run: values, parsed text and llm call are stored", async () => {
    const { runId, versionId } = await newInvoice(prisma);
    const outcome = await processRun(makeRunnerDeps(prisma, okProvider()), runId);
    expect(outcome).toBe("extracted");

    const r = await run(runId);
    expect(r).toMatchObject({ status: "extracted", attempt: 1, lastError: null });
    expect(r.completedAt).not.toBeNull();
    const values = await prisma.extractedValue.findMany({ where: { versionId } });
    expect(values.map((v) => v.field).sort()).toEqual(Object.keys(INVOICE_VALUES).sort());
    expect(values.every((v) => v.value !== null && v.gapReason === null)).toBe(true);
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).parsedText).toBe(INVOICE_TEXT);
    const calls = await prisma.llmCall.findMany({ where: { runId } });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ attempt: 1, model: "fake-model", error: null });
  });

  it("stores missing fields as gaps with a reason", async () => {
    const { runId, versionId } = await newInvoice(prisma);
    const partial = new FakeProvider((req) => foundFields(req, { invoice_number: "T-1" }));
    await processRun(makeRunnerDeps(prisma, partial), runId);
    const gaps = await prisma.extractedValue.findMany({ where: { versionId, value: null } });
    expect(gaps).toHaveLength(4);
    expect(gaps.every((g) => g.gapReason)).toBe(true);
  });

  it("creates no duplicate values when the same run is executed twice", async () => {
    const { runId, versionId } = await newInvoice(prisma);
    const deps = makeRunnerDeps(prisma, okProvider());
    await processRun(deps, runId);
    const before = await prisma.extractedValue.findMany({ where: { versionId }, orderBy: { field: "asc" } });

    await prisma.$executeRaw`UPDATE extraction_runs SET status = 'queued', available_at = now() WHERE id = ${runId}::uuid`;
    expect(await processRun(deps, runId)).toBe("extracted");

    const after = await prisma.extractedValue.findMany({ where: { versionId }, orderBy: { field: "asc" } });
    expect(after).toHaveLength(5);
    expect(after.map((v) => v.id)).toEqual(before.map((v) => v.id));
    expect((await run(runId)).attempt).toBe(2);
  });

  it("acknowledges a run that is already owned without touching it", async () => {
    const { runId } = await newInvoice(prisma);
    await claimRun(prisma, runId, "someone-else", 60);
    expect(await processRun(makeRunnerDeps(prisma, okProvider()), runId)).toBe("not-claimed");
    expect((await run(runId)).workerId).toBe("someone-else");
  });

  it("fails visibly with a configuration message when no API key is set", async () => {
    const { runId } = await newInvoice(prisma);
    const deps = makeRunnerDeps(prisma, () =>
      createProvider({ baseUrl: "http://x", model: "m", apiKey: "", timeoutMs: 1000 }),
    );
    expect(await processRun(deps, runId)).toBe("failed");
    const r = await run(runId);
    expect(r.status).toBe("failed");
    expect(r.attempt).toBe(1);
    expect(r.lastError).toContain("LLM_API_KEY is not set");
  });

  it("retries transient errors with 5s, 20s, 60s, 60s backoff and fails after five attempts", async () => {
    const { runId } = await newInvoice(prisma);
    const flaky = new FakeProvider(() => {
      throw new TransientError("upstream 503", { prompt: "p", rawResponse: "oops" });
    });
    const deps = makeRunnerDeps(prisma, flaky);
    const backoffs = [5, 20, 60, 60];

    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await processRun(deps, runId)).toBe("queued");
      const r = await run(runId);
      expect(r.lastError).toBe("upstream 503");
      const waitS = (r.availableAt.getTime() - Date.now()) / 1000;
      expect(waitS).toBeGreaterThan((backoffs[attempt - 1] ?? 0) - 4);
      expect(waitS).toBeLessThan((backoffs[attempt - 1] ?? 0) + 2);
      // Not claimable until the backoff elapses.
      expect(await processRun(deps, runId)).toBe("not-claimed");
      await prisma.$executeRaw`UPDATE extraction_runs SET available_at = now() WHERE id = ${runId}::uuid`;
    }
    expect(await processRun(deps, runId)).toBe("failed");

    const r = await run(runId);
    expect(r).toMatchObject({ status: "failed", attempt: 5, lastError: "upstream 503" });
    const calls = await prisma.llmCall.findMany({ where: { runId }, orderBy: { attempt: "asc" } });
    expect(calls.map((c) => c.attempt)).toEqual([1, 2, 3, 4, 5]);
    expect(calls[0]).toMatchObject({ prompt: "p", rawResponse: "oops", error: "upstream 503" });
  });

  it("treats a timed-out provider call as a transient error", async () => {
    const { runId } = await newInvoice(prisma);
    const hang = new FakeProvider((_req, { signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    const deps = makeRunnerDeps(prisma, hang, { config: { leaseSeconds: 60, heartbeatSeconds: 15, llmTimeoutMs: 200 } });
    expect(await processRun(deps, runId)).toBe("queued");
    expect((await run(runId)).lastError).toContain("timed out");
  });

  it("stores fabricated evidence as a gap and keeps the valid fields", async () => {
    const { runId, versionId } = await newInvoice(prisma);
    const liar = new FakeProvider((req) =>
      foundFields(req, INVOICE_VALUES).map((r) =>
        r.field === "due_date" ? { ...r, raw_value: "2099-01-01", normalized_value: "2099-01-01", evidence: "due_date: 2099-01-01" } : r,
      ),
    );
    expect(await processRun(makeRunnerDeps(prisma, liar), runId)).toBe("extracted");
    const due = await prisma.extractedValue.findUniqueOrThrow({ where: { versionId_field: { versionId, field: "due_date" } } });
    expect(due).toMatchObject({ value: null, rawValue: null, evidence: null, gapReason: GAP_EVIDENCE });
    expect(await prisma.extractedValue.count({ where: { versionId, value: { not: null } } })).toBe(4);
  });

  it("stores offsets that point at the verbatim evidence in the stored parsed text", async () => {
    const { runId, versionId } = await newInvoice(prisma);
    await processRun(makeRunnerDeps(prisma, okProvider()), runId);
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    const values = await prisma.extractedValue.findMany({ where: { versionId } });
    expect(values).toHaveLength(5);
    for (const v of values) {
      expect(v.evidenceStart).not.toBeNull();
      expect(version.parsedText?.slice(v.evidenceStart ?? 0, v.evidenceEnd ?? 0)).toBe(v.evidence);
    }
  });

  it("stores the prompt and raw response of the call", async () => {
    const { runId } = await newInvoice(prisma);
    await processRun(makeRunnerDeps(prisma, okProvider()), runId);
    const call = await prisma.llmCall.findFirstOrThrow({ where: { runId } });
    expect(call.prompt).toBe("fake prompt");
    expect(call.rawResponse).toContain("invoice_number");
  });

  it("extracts a real fixture PDF end to end with the real parser and a fake model quoting the text", async () => {
    const pdf = new Uint8Array(readFileSync(join(fixturesDir(), "documents", "invoice-001.pdf")));
    const created = await createDocument(prisma, { type: "invoice", title: "fx", filename: "invoice-001.pdf", pdf });
    if (!created) throw new Error("not created");
    const quoting = new FakeProvider((req) => {
      const line = (label: string): string => req.text.split("\n").find((l) => l.startsWith(label)) ?? "";
      const result = (field: string, label: string, raw: string, normalized: string): RawFieldResult => ({
        field, raw_value: raw, normalized_value: normalized, evidence: line(label), not_found_reason: null,
      });
      return [
        result("invoice_number", "Invoice Number:", "INV-2025-0847", "INV-2025-0847"),
        result("issue_date", "Issue Date:", "2025-09-14", "2025-09-14"),
        result("due_date", "Due Date:", "2025-10-14", "2025-10-14"),
        { field: "vendor_name", raw_value: "MERIDIAN OFFICE SUPPLIES LLC", normalized_value: "MERIDIAN OFFICE SUPPLIES LLC", evidence: "MERIDIAN OFFICE SUPPLIES LLC", not_found_reason: null },
        result("total_amount", "Total Due:", "$5,230.29", "5230.29"),
      ];
    });
    const outcome = await processRun(makeRunnerDeps(prisma, quoting, { parseText: parsePdfText }), created.runId);
    expect(outcome).toBe("extracted");
    const values = await prisma.extractedValue.findMany({ where: { versionId: created.versionId } });
    expect(Object.fromEntries(values.map((v) => [v.field, v.value]))).toEqual({
      invoice_number: "INV-2025-0847", issue_date: "2025-09-14", due_date: "2025-10-14",
      vendor_name: "MERIDIAN OFFICE SUPPLIES LLC", total_amount: "5230.29",
    });
  });

  it("fails permanently, without retries, when the PDF cannot be parsed", async () => {
    const bad = await createDocument(prisma, { type: "invoice", title: "bad", filename: "bad.pdf", pdf: new Uint8Array(Buffer.from("%PDF-1.4 truncated")) });
    if (!bad) throw new Error("not created");
    const outcome = await processRun(makeRunnerDeps(prisma, okProvider(), { parseText: parsePdfText }), bad.runId);
    expect(outcome).toBe("failed");
    const r = await run(bad.runId);
    expect(r.attempt).toBe(1);
    expect(r.lastError).toContain("PDF could not be parsed");
  });

  it("aborts without writing anything when a heartbeat shows the run was taken over", async () => {
    const { runId, versionId } = await newInvoice(prisma);
    let aborted = false;
    const hanging = new FakeProvider(
      (_req, { signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted by heartbeat"));
          });
        }),
    );
    const deps = makeRunnerDeps(prisma, hanging, {
      workerId: "victim",
      config: { leaseSeconds: 60, heartbeatSeconds: 0.05, llmTimeoutMs: 20000 },
    });
    const pending = processRun(deps, runId);
    await waitFor(async () => (hanging.calls.length > 0 ? true : null));

    // Another worker takes the run over (as after a lease expiry and re-claim).
    await prisma.$executeRaw`UPDATE extraction_runs SET attempt = attempt + 1, worker_id = 'thief', lease_expires_at = now() + interval '60 seconds' WHERE id = ${runId}::uuid`;

    expect(await pending).toBe("ownership-lost");
    expect(aborted).toBe(true);
    const r = await run(runId);
    expect(r).toMatchObject({ status: "extracting", workerId: "thief", lastError: null, attempt: 2 });
    expect(await prisma.extractedValue.count({ where: { versionId } })).toBe(0);
    expect(await prisma.llmCall.count({ where: { runId } })).toBe(0);
  });

  it("discards a stale worker's result after a newer attempt claimed the run", async () => {
    const { runId, versionId } = await newInvoice(prisma);
    const gate = deferred();
    const slow = new FakeProvider(async (req) => {
      await gate.promise;
      return foundFields(req, { ...INVOICE_VALUES, invoice_number: "STALE" });
    });
    const a = processRun(makeRunnerDeps(prisma, slow, { workerId: "A" }), runId);
    await waitFor(async () => (slow.calls.length > 0 ? true : null));

    // A's lease lapses; the reconciler requeues the run and worker B finishes it.
    await prisma.$executeRaw`UPDATE extraction_runs SET lease_expires_at = now() - interval '1 second' WHERE id = ${runId}::uuid`;
    await reconcileOnce({ prisma, enqueue: async () => undefined, logger: makeRunnerDeps(prisma, slow).logger });
    expect(await processRun(makeRunnerDeps(prisma, okProvider(), { workerId: "B" }), runId)).toBe("extracted");

    gate.resolve();
    expect(await a).toBe("ownership-lost");
    const stored = await prisma.extractedValue.findUniqueOrThrow({ where: { versionId_field: { versionId, field: "invoice_number" } } });
    expect(stored.value).toBe("T-1");
    expect(await prisma.extractedValue.count({ where: { versionId } })).toBe(5);
    expect(await status(runId)).toBe("extracted");
  });
});

describe("reconciler", () => {
  it("recovers an expired lease: requeue, enqueue, then the worker completes it", async () => {
    const { runId } = await newInvoice(prisma);
    await claimRun(prisma, runId, "crashed-worker", 60);
    await prisma.$executeRaw`UPDATE extraction_runs SET lease_expires_at = now() - interval '1 second' WHERE id = ${runId}::uuid`;

    stack = createStack(prisma);
    const result = await reconcileOnce(stack.reconcilerDeps);
    expect(result).toMatchObject({ requeued: 1, enqueued: 1 });
    expect((await run(runId)).lastError).toBe("lease expired");

    stack.startWorker(makeRunnerDeps(prisma, okProvider()));
    await waitStatus(runId, "extracted");
    expect((await run(runId)).attempt).toBe(2);
  });

  it("fails a run whose lease expired with no attempts left", async () => {
    const { runId } = await newInvoice(prisma);
    await claimRun(prisma, runId, "w", 60);
    await prisma.$executeRaw`UPDATE extraction_runs SET attempt_limit = 1, lease_expires_at = now() - interval '1 second' WHERE id = ${runId}::uuid`;
    await reconcileOnce({ prisma, enqueue: async () => undefined, logger: makeRunnerDeps(prisma, okProvider()).logger });
    const r = await run(runId);
    expect(r.status).toBe("failed");
    expect(r.lastError).toBe("lease expired");
  });

  it("boot sweep recovers work left by a previous process without waiting for the lease", async () => {
    const { runId } = await newInvoice(prisma);
    await claimRun(prisma, runId, "previous-process", 3600);
    stack = createStack(prisma);
    await bootSweep(stack.reconcilerDeps, "new-process");
    await reconcileOnce(stack.reconcilerDeps);
    stack.startWorker(makeRunnerDeps(prisma, okProvider(), { workerId: "new-process" }));
    await waitStatus(runId, "extracted");
  });

  it("does not enqueue a run whose backoff has not elapsed", async () => {
    const { runId } = await newInvoice(prisma);
    await prisma.$executeRaw`UPDATE extraction_runs SET available_at = now() + interval '1 hour' WHERE id = ${runId}::uuid`;
    stack = createStack(prisma);
    expect((await reconcileOnce(stack.reconcilerDeps)).enqueued).toBe(0);
  });
});

describe("boot recovery", () => {
  const missingKey = "LLM_API_KEY is not set: extraction is not configured.";
  const failRun = (runId: string, error: string) =>
    prisma.$executeRaw`UPDATE extraction_runs SET status = 'failed', attempt = 1, last_error = ${error}, completed_at = now() WHERE id = ${runId}::uuid`;

  it("requeues runs that failed only for a missing key when a key is now configured, so they extract without a manual retry", async () => {
    const a = await newInvoice(prisma);
    const b = await newInvoice(prisma);
    await failRun(a.runId, missingKey);
    await failRun(b.runId, "PDF could not be parsed: bad");

    stack = createStack(prisma);
    await recoverOnBoot(stack.reconcilerDeps, { selfWorkerId: "w", apiKeyConfigured: true, maxAttempts: 3 });
    const ra = await run(a.runId);
    expect(ra).toMatchObject({ status: "queued", lastError: null, attemptLimit: 4, attempt: 1 });
    expect((await run(b.runId)).status).toBe("failed");

    stack.startWorker(makeRunnerDeps(prisma, okProvider(), { workerId: "w" }));
    await waitStatus(a.runId, "extracted");
    expect((await run(b.runId)).status).toBe("failed");
  });

  it("leaves missing-key failures alone while no key is configured", async () => {
    const a = await newInvoice(prisma);
    await failRun(a.runId, missingKey);
    stack = createStack(prisma);
    await recoverOnBoot(stack.reconcilerDeps, { selfWorkerId: "w", apiKeyConfigured: false, maxAttempts: 3 });
    expect((await run(a.runId)).status).toBe("failed");
  });

  it("does not requeue a failed run of a version that is no longer current", async () => {
    const a = await newInvoice(prisma);
    await failRun(a.runId, missingKey);
    await prisma.$executeRaw`UPDATE documents SET current_version_id = NULL WHERE id = ${a.documentId}`;
    stack = createStack(prisma);
    await recoverOnBoot(stack.reconcilerDeps, { selfWorkerId: "w", apiKeyConfigured: true, maxAttempts: 3 });
    expect((await run(a.runId)).status).toBe("failed");
  });
});

describe("Redis loss", () => {
  it("recovers a queued run whose job was lost to a flush before any worker saw it", async () => {
    const { runId } = await newInvoice(prisma);
    stack = createStack(prisma);
    await stack.queue.add("extract", { runId }, { jobId: runId, removeOnComplete: true });
    expect((await stack.queue.getJobCounts("waiting")).waiting).toBe(1);

    await flushRedis();
    expect((await stack.queue.getJobCounts("waiting")).waiting).toBe(0);

    stack.startWorker(makeRunnerDeps(prisma, okProvider()));
    stack.startReconciler(1);
    await waitStatus(runId, "extracted");
  });

  it("recovers a queued run after a flush while the worker keeps running", async () => {
    stack = createStack(prisma);
    stack.startWorker(makeRunnerDeps(prisma, okProvider()));
    stack.startReconciler(1);
    // A run with no job at all models a message lost to Redis.
    const { runId } = await newInvoice(prisma);
    await flushRedis();
    await waitStatus(runId, "extracted");
  });

  it("recovers a job that was waiting behind a busy worker when Redis was flushed", async () => {
    const gate = deferred();
    const provider = new FakeProvider(async (req) => {
      await gate.promise;
      return foundFields(req, INVOICE_VALUES);
    });
    stack = createStack(prisma);
    stack.startWorker(makeRunnerDeps(prisma, provider));
    stack.startReconciler(1);

    const first = await newInvoice(prisma);
    await stack.queue.add("extract", { runId: first.runId }, { jobId: first.runId, removeOnComplete: true });
    await waitStatus(first.runId, "extracting");

    const second = await newInvoice(prisma);
    await stack.queue.add("extract", { runId: second.runId }, { jobId: second.runId, removeOnComplete: true });
    expect((await stack.queue.getJobCounts("waiting")).waiting).toBe(1);
    await flushRedis();
    expect((await stack.queue.getJobCounts("waiting")).waiting).toBe(0);

    gate.resolve();
    await waitStatus(first.runId, "extracted");
    await waitStatus(second.runId, "extracted");
  });

  it("keeps a run that was extracting during the flush: it completes in Postgres and the stack keeps working", async () => {
    const gate = deferred();
    const provider = new FakeProvider(async (req) => {
      await gate.promise;
      return foundFields(req, INVOICE_VALUES);
    });
    stack = createStack(prisma);
    stack.startWorker(makeRunnerDeps(prisma, provider));
    stack.startReconciler(1);

    const { runId, versionId } = await newInvoice(prisma);
    await stack.queue.add("extract", { runId }, { jobId: runId, removeOnComplete: true });
    await waitStatus(runId, "extracting");

    await flushRedis();
    gate.resolve();
    await waitStatus(runId, "extracted");
    expect(await prisma.extractedValue.count({ where: { versionId } })).toBe(5);

    // The queue still accepts and runs new work after the flush.
    provider.setHandler((req) => foundFields(req, INVOICE_VALUES));
    const next = await newInvoice(prisma);
    await stack.queue.add("extract", { runId: next.runId }, { jobId: next.runId, removeOnComplete: true });
    await waitStatus(next.runId, "extracted");
  });

  it("recovers a run stuck extracting after a flush plus a worker crash", async () => {
    const { runId } = await newInvoice(prisma);
    await claimRun(prisma, runId, "dead-worker", 3600);
    await flushRedis();
    stack = createStack(prisma);
    await bootSweep(stack.reconcilerDeps, "restarted-worker");
    stack.startWorker(makeRunnerDeps(prisma, okProvider(), { workerId: "restarted-worker" }));
    stack.startReconciler(1);
    await waitStatus(runId, "extracted");
  });
});
