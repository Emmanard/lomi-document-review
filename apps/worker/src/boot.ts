import { requeueFailedRunsByError } from "@lomi/db";
import { MISSING_API_KEY_MESSAGE } from "@lomi/extraction";
import { bootSweep, reconcileOnce, type ReconcileResult, type ReconcilerDeps } from "./reconciler.js";

export interface BootOptions {
  selfWorkerId: string;
  apiKeyConfigured: boolean;
  maxAttempts: number;
}

/**
 * Startup recovery, in order: expire leases left by other worker identities, requeue
 * runs that only failed for lack of an API key (when one is configured now), then
 * run a reconcile pass so everything due is enqueued immediately.
 */
export async function recoverOnBoot(deps: ReconcilerDeps, opts: BootOptions): Promise<ReconcileResult> {
  await bootSweep(deps, opts.selfWorkerId);
  if (opts.apiKeyConfigured) {
    const n = await requeueFailedRunsByError(deps.prisma, MISSING_API_KEY_MESSAGE, opts.maxAttempts);
    if (n > 0) deps.logger.info("requeued runs that failed for a missing API key", { runs: n });
  }
  return reconcileOnce(deps);
}
