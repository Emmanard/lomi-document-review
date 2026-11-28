import { createPrisma } from "@lomi/db";
import { createLogger, installProcessErrorLogging, errorMessage, loadConfig, loadFieldConfig, retryUntil } from "@lomi/shared";
import { createExtractionQueue, createProducerConnection, enqueueRun } from "@lomi/shared/queue";
import { createApp } from "./app.js";

const config = loadConfig();
const logger = createLogger(config.logLevel, { service: "api" });
const prisma = createPrisma(config.databaseUrl);
installProcessErrorLogging(logger);
const redis = createProducerConnection(config.redisUrl);
redis.on("error", (err) => logger.warn("redis error", { error: errorMessage(err) }));
const queue = createExtractionQueue(redis);
queue.on("error", (err) => logger.warn("queue error", { error: errorMessage(err) }));

await retryUntil(() => prisma.$queryRaw`SELECT 1`, {
  attempts: 60,
  delayMs: 1000,
  onError: (err, n) => logger.warn("waiting for postgres", { attempt: n, error: errorMessage(err) }),
});

const app = createApp({
  prisma,
  fieldConfig: loadFieldConfig(),
  enqueue: (runId) => enqueueRun(queue, runId),
  logger,
  maxAttempts: config.maxAttempts,
});
const server = app.listen(config.port, () => logger.info("api listening", { port: config.port }));

const shutdown = (): void => {
  logger.info("shutting down");
  server.close(() => {
    void Promise.allSettled([queue.close(), prisma.$disconnect()]).then(() => process.exit(0));
  });
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
