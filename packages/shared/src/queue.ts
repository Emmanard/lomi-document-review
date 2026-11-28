import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";

export const QUEUE_NAME = "extraction";

export const JOB_OPTIONS: JobsOptions = {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: true,
};

/**
 * Connection for producers. Commands error after one failed reconnect instead of waiting
 * forever. (enableOfflineQueue: false breaks ioredis's own ready check, so it is not used.)
 */
export function createProducerConnection(url: string): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });
}

/** Connection for BullMQ workers: blocking commands require maxRetriesPerRequest null. */
export function createWorkerConnection(url: string): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: null,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });
}

export function createExtractionQueue(connection: Redis): Queue {
  return new Queue(QUEUE_NAME, { connection });
}

/** Enqueue a wake-up message. The run id is the job id, so duplicates are ignored. */
export async function enqueueRun(queue: Queue, runId: string): Promise<void> {
  await queue.add("extract", { runId }, { ...JOB_OPTIONS, jobId: runId });
}
