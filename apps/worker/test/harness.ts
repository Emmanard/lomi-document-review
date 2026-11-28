import { Redis } from "ioredis";
import type { Queue, Worker } from "bullmq";
import { createDocument, type PrismaClient } from "@lomi/db";
import { FakeProvider } from "@lomi/extraction/testing";
import { PermanentError, type ExtractionProvider } from "@lomi/extraction";
import { createLogger, loadFieldConfig, sleep } from "@lomi/shared";
import { createExtractionQueue, createProducerConnection, createWorkerConnection, enqueueRun } from "@lomi/shared/queue";
import { startQueueWorker } from "../src/queue-worker.js";
import { startReconciler, type ReconcilerDeps } from "../src/reconciler.js";
import { processRun, type RunnerDeps } from "../src/runner.js";

export const testRedisUrl = (): string => process.env["TEST_REDIS_URL"] ?? "redis://localhost:6379/15";
export const logger = createLogger("error");
export const fieldConfig = loadFieldConfig();

export const INVOICE_VALUES = {
  invoice_number: "T-1",
  issue_date: "2025-01-02",
  due_date: "2025-02-02",
  vendor_name: "Test Vendor",
  total_amount: "10.00",
};

/** Text a fake provider can quote from: one "field: value" line per invoice field. */
export const INVOICE_TEXT = Object.entries(INVOICE_VALUES)
  .map(([k, v]) => `${k}: ${v}`)
  .join("\n");

export function makeRunnerDeps(
  prisma: PrismaClient,
  provider: ExtractionProvider | (() => ExtractionProvider),
  over: Partial<RunnerDeps> = {},
): RunnerDeps {
  return {
    prisma,
    config: { leaseSeconds: 60, heartbeatSeconds: 15, llmTimeoutMs: 5000 },
    fieldConfig,
    workerId: "test-worker",
    logger,
    getProvider: typeof provider === "function" ? provider : () => provider,
    parseText: async () => INVOICE_TEXT,
    ...over,
  };
}

export const tinyPdf = (): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from("%PDF-1.4 test"));

export async function newInvoice(prisma: PrismaClient): Promise<{ runId: string; versionId: string; documentId: string }> {
  const c = await createDocument(prisma, { type: "invoice", title: "t", filename: "a.pdf", pdf: tinyPdf() });
  if (!c) throw new Error("not created");
  return c;
}

export async function waitFor<T>(fn: () => Promise<T | null | false | undefined>, timeoutMs = 15000, stepMs = 100): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await sleep(stepMs);
  }
}

export interface Stack {
  queue: Queue;
  worker: Worker | null;
  redis: Redis;
  reconcilerDeps: ReconcilerDeps;
  startWorker(deps: RunnerDeps): void;
  startReconciler(intervalSeconds: number): void;
  stop(): Promise<void>;
}

/** Real BullMQ queue/worker and reconciler against the test Redis. Only the provider is fake. */
export function createStack(prisma: PrismaClient): Stack {
  const producer = createProducerConnection(testRedisUrl());
  producer.on("error", () => undefined);
  const queue = createExtractionQueue(producer);
  queue.on("error", () => undefined);
  const workerConn = createWorkerConnection(testRedisUrl());
  workerConn.on("error", () => undefined);
  const reconcilerDeps: ReconcilerDeps = { prisma, enqueue: (id) => enqueueRun(queue, id), logger };
  let rec: { stop: () => void } | null = null;
  const stack: Stack = {
    queue,
    worker: null,
    redis: producer,
    reconcilerDeps,
    startWorker(deps) {
      stack.worker = startQueueWorker(workerConn, (id) => processRun(deps, id), logger);
    },
    startReconciler(intervalSeconds) {
      rec = startReconciler(reconcilerDeps, intervalSeconds);
    },
    async stop() {
      rec?.stop();
      // Shutdown races with in-flight blocking commands; close errors are expected and irrelevant here.
      await stack.worker?.close(true).catch(() => undefined);
      await queue.close().catch(() => undefined);
      await sleep(50);
      workerConn.disconnect();
      producer.disconnect();
    },
  };
  return stack;
}

export async function flushRedis(): Promise<void> {
  const r = new Redis(testRedisUrl());
  try {
    // The test Redis lives in its own logical db, so FLUSHDB loses exactly what FLUSHALL would for these keys.
    await r.flushdb();
  } finally {
    r.disconnect();
  }
}

export { FakeProvider, PermanentError };
