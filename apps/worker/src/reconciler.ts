import { expireForeignLeases, expireLeases, findDispatchableRuns, type PrismaClient } from "@lomi/db";
import { errorMessage, type Logger } from "@lomi/shared";

export interface ReconcilerDeps {
  prisma: PrismaClient;
  enqueue: (runId: string) => Promise<void>;
  logger: Logger;
}

export interface ReconcileResult {
  requeued: number;
  failed: number;
  enqueued: number;
}

/** One reconcile pass: expire stale leases, then enqueue every due queued run. */
export async function reconcileOnce(deps: ReconcilerDeps): Promise<ReconcileResult> {
  const { requeued, failed } = await expireLeases(deps.prisma);
  if (requeued || failed) deps.logger.warn("expired leases", { requeued, failed });

  const due = await findDispatchableRuns(deps.prisma);
  let enqueued = 0;
  for (const runId of due) {
    try {
      await deps.enqueue(runId);
      enqueued++;
    } catch (err) {
      deps.logger.warn("reconciler enqueue failed", { runId, error: errorMessage(err) });
    }
  }
  return { requeued, failed, enqueued };
}

/** Boot-time sweep (single-worker deployment): expire leases held by any other worker identity. */
export async function bootSweep(deps: ReconcilerDeps, selfWorkerId: string): Promise<void> {
  const swept = await expireForeignLeases(deps.prisma, selfWorkerId);
  if (swept > 0) deps.logger.warn("boot sweep expired foreign leases", { swept });
}

export function startReconciler(deps: ReconcilerDeps, intervalSeconds: number): { stop: () => void } {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    reconcileOnce(deps)
      .catch((err: unknown) => deps.logger.error("reconcile failed", { error: errorMessage(err) }))
      .finally(() => {
        running = false;
      });
  }, intervalSeconds * 1000);
  return { stop: () => clearInterval(timer) };
}
