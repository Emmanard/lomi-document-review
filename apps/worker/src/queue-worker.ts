import { Worker } from "bullmq";
import type { Redis } from "ioredis";
import { z } from "zod";
import { errorMessage, type Logger } from "@lomi/shared";
import { QUEUE_NAME } from "@lomi/shared/queue";

const jobData = z.object({ runId: z.string().uuid() });

/**
 * BullMQ consumer. The job is only a wake-up message carrying the run id; all
 * state lives in Postgres. Errors from Redis (including after FLUSHALL) are logged, never fatal.
 */
export function startQueueWorker(
  connection: Redis,
  handle: (runId: string) => Promise<unknown>,
  logger: Logger,
): Worker {
  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      const parsed = jobData.safeParse(job.data);
      if (!parsed.success) {
        logger.warn("ignoring malformed job", { jobId: job.id });
        return;
      }
      await handle(parsed.data.runId);
    },
    {
      connection,
      concurrency: 1,
      // A worker that dies leaves its BullMQ job "active" until the lock expires and the stall
      // checker moves it. Shorter than BullMQ's 30s/30s defaults so recovery after a crash is quick.
      // Correctness does not depend on this: Postgres leases and fencing decide who owns a run.
      lockDuration: 10_000,
      stalledInterval: 5_000,
    },
  );
  worker.on("error", (err) => logger.warn("queue worker error", { error: errorMessage(err) }));
  worker.on("failed", (job, err) => logger.warn("job failed", { jobId: job?.id, error: err.message }));
  return worker;
}
