import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { createPrisma } from "@lomi/db";
import { createProvider, parsePdfText } from "@lomi/extraction";
import { createLogger, installProcessErrorLogging, errorMessage, loadConfig, loadFieldConfig, retryUntil } from "@lomi/shared";
import {
  createExtractionQueue,
  createProducerConnection,
  createWorkerConnection,
  enqueueRun,
} from "@lomi/shared/queue";
import { startQueueWorker } from "./queue-worker.js";
import { recoverOnBoot } from "./boot.js";
import { startReconciler } from "./reconciler.js";
import { processRun } from "./runner.js";

const config = loadConfig();
const workerId = `worker-${hostname()}-${randomUUID().slice(0, 8)}`;
const logger = createLogger(config.logLevel, { service: "worker", workerId });
const prisma = createPrisma(config.databaseUrl);
installProcessErrorLogging(logger);

const producerConn = createProducerConnection(config.redisUrl);
producerConn.on("error", (err) => logger.warn("redis producer error", { error: errorMessage(err) }));
const queue = createExtractionQueue(producerConn);
queue.on("error", (err) => logger.warn("queue error", { error: errorMessage(err) }));
const workerConn = createWorkerConnection(config.redisUrl);
workerConn.on("error", (err) => logger.warn("redis worker error", { error: errorMessage(err) }));

await retryUntil(() => prisma.$queryRaw`SELECT 1`, {
  attempts: 60,
  delayMs: 1000,
  onError: (err, n) => logger.warn("waiting for postgres", { attempt: n, error: errorMessage(err) }),
});

const reconcilerDeps = { prisma, enqueue: (id: string) => enqueueRun(queue, id), logger };
const fieldConfig = loadFieldConfig();

const runnerDeps = {
  prisma,
  config,
  fieldConfig,
  workerId,
  logger,
  // Fails with a visible configuration error when LLM_API_KEY is missing.
  getProvider: () =>
    createProvider({
      baseUrl: config.llmBaseUrl,
      model: config.llmModel,
      apiKey: config.llmApiKey,
      timeoutMs: config.llmTimeoutMs,
    }),
  parseText: parsePdfText,
};

await recoverOnBoot(reconcilerDeps, {
  selfWorkerId: workerId,
  apiKeyConfigured: config.llmApiKey.trim().length > 0,
  maxAttempts: config.maxAttempts,
}).catch((err: unknown) => logger.error("boot recovery failed", { error: errorMessage(err) }));

const worker = startQueueWorker(workerConn, (runId) => processRun(runnerDeps, runId), logger);
const reconciler = startReconciler(reconcilerDeps, config.reconcileSeconds);
logger.info("worker started");

const shutdown = (): void => {
  logger.info("shutting down");
  reconciler.stop();
  const closing = Promise.allSettled([worker.close(), queue.close()]);
  const grace = new Promise((resolve) => setTimeout(resolve, 8000));
  // An unfinished run is recovered by lease expiry, so a bounded wait is safe.
  void Promise.race([closing, grace]).then(() => prisma.$disconnect()).finally(() => process.exit(0));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
