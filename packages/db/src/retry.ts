import type { PrismaClient } from "./client.js";
import { NotFoundError, RetryNotAllowedError } from "./errors.js";

export interface RetryResult {
  /** "requeued": a failed run was put back in the queue. "noop": already extracted. */
  outcome: "requeued" | "noop";
  documentId: string;
  versionId: string;
  versionNumber: number;
  runId: string;
}

/**
 * Manual retry of the current version. Only a failed run is requeued: the attempt
 * budget is extended (attempt_limit = attempt + maxAttempts) while `attempt` stays
 * monotonic. An extracted run is a no-op; queued or extracting is rejected.
 */
export async function retryRun(prisma: PrismaClient, documentId: string, maxAttempts: number): Promise<RetryResult> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM documents WHERE id = ${documentId} FOR UPDATE`;
    if (locked.length === 0) throw new NotFoundError(`Document ${documentId} not found`);

    const doc = await tx.document.findUniqueOrThrow({
      where: { id: documentId },
      select: { currentVersion: { select: { id: true, versionNumber: true, run: { select: { id: true } } } } },
    });
    const version = doc.currentVersion;
    if (!version?.run) throw new NotFoundError(`Document ${documentId} has no current version`);
    const base = { documentId, versionId: version.id, versionNumber: version.versionNumber, runId: version.run.id };

    const updated = await tx.$queryRaw<{ id: string }[]>`
      UPDATE extraction_runs
      SET status = 'queued', attempt_limit = attempt + ${maxAttempts}::int, available_at = now(),
          completed_at = NULL, worker_id = NULL, lease_expires_at = NULL
      WHERE id = ${version.run.id}::uuid AND status = 'failed'
      RETURNING id`;
    if (updated.length === 1) return { outcome: "requeued", ...base };

    const run = await tx.extractionRun.findUniqueOrThrow({ where: { id: version.run.id }, select: { status: true } });
    if (run.status === "extracted") return { outcome: "noop", ...base };
    throw new RetryNotAllowedError(run.status);
  });
}
