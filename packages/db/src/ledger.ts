import type { DocumentType } from "@lomi/shared";
import type { PrismaClient } from "./client.js";

export interface ClaimResult {
  attempt: number;
}

/** Atomically moves a queued, available run to extracting. Null means someone else owns it or it is not due. */
export async function claimRun(
  prisma: PrismaClient,
  runId: string,
  workerId: string,
  leaseSeconds: number,
): Promise<ClaimResult | null> {
  const rows = await prisma.$queryRaw<{ attempt: number }[]>`
    UPDATE extraction_runs
    SET status = 'extracting', attempt = attempt + 1, worker_id = ${workerId},
        lease_expires_at = now() + make_interval(secs => ${leaseSeconds}::double precision),
        started_at = COALESCE(started_at, now())
    WHERE id = ${runId}::uuid AND status = 'queued' AND available_at <= now()
    RETURNING attempt`;
  const row = rows[0];
  return row ? { attempt: row.attempt } : null;
}

/** Extends the lease. False means ownership was lost and the caller must stop without writing. */
export async function heartbeat(
  prisma: PrismaClient,
  runId: string,
  attempt: number,
  workerId: string,
  leaseSeconds: number,
): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE extraction_runs
    SET lease_expires_at = now() + make_interval(secs => ${leaseSeconds}::double precision)
    WHERE id = ${runId}::uuid AND attempt = ${attempt}::int AND worker_id = ${workerId} AND status = 'extracting'
    RETURNING id`;
  return rows.length === 1;
}

export interface RunContext {
  runId: string;
  versionId: string;
  documentId: string;
  documentType: DocumentType;
  versionNumber: number;
  pdf: Uint8Array;
}

export async function loadRunContext(prisma: PrismaClient, runId: string): Promise<RunContext | null> {
  const run = await prisma.extractionRun.findUnique({
    where: { id: runId },
    select: {
      id: true,
      version: {
        select: {
          id: true,
          documentId: true,
          versionNumber: true,
          pdf: true,
          document: { select: { type: true } },
        },
      },
    },
  });
  if (!run) return null;
  return {
    runId: run.id,
    versionId: run.version.id,
    documentId: run.version.documentId,
    documentType: run.version.document.type,
    versionNumber: run.version.versionNumber,
    pdf: run.version.pdf,
  };
}

export interface LlmCallRecord {
  runId: string;
  attempt: number;
  model: string;
  prompt: string;
  rawResponse: string | null;
  error: string | null;
  startedAt: Date;
  finishedAt: Date;
}

export async function recordLlmCall(prisma: PrismaClient, call: LlmCallRecord): Promise<void> {
  await prisma.llmCall.create({ data: call });
}

export interface ValueRow {
  field: string;
  fieldType: string;
  rawValue: string | null;
  value: string | null;
  evidence: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  gapReason: string | null;
}

export interface PersistInput {
  runId: string;
  attempt: number;
  workerId: string;
  versionId: string;
  parsedText: string;
  values: ValueRow[];
}

/**
 * Fenced commit in one short transaction. The run update goes first so its row
 * lock is held before any insert. False means the fence failed and nothing was written.
 */
export async function persistExtraction(prisma: PrismaClient, input: PersistInput): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const fenced = await tx.$queryRaw<{ id: string }[]>`
      UPDATE extraction_runs
      SET status = 'extracted', completed_at = now(), last_error = NULL,
          worker_id = NULL, lease_expires_at = NULL
      WHERE id = ${input.runId}::uuid AND attempt = ${input.attempt}::int
        AND worker_id = ${input.workerId} AND status = 'extracting'
      RETURNING id`;
    if (fenced.length === 0) return false;

    await tx.$executeRaw`
      UPDATE document_versions SET parsed_text = ${input.parsedText}
      WHERE id = ${input.versionId}::uuid AND parsed_text IS NULL`;

    await tx.extractedValue.createMany({
      data: input.values.map((v) => ({ versionId: input.versionId, ...v })),
      skipDuplicates: true,
    });
    return true;
  });
}

export interface FailInput {
  runId: string;
  attempt: number;
  workerId: string;
  error: string;
  permanent: boolean;
  backoffSeconds: number;
}

/**
 * Fenced failure handling. Permanent errors, or an exhausted attempt budget, end
 * in failed; otherwise the run is requeued after a backoff. Null means the fence failed.
 */
export async function failOrRetryRun(prisma: PrismaClient, input: FailInput): Promise<"queued" | "failed" | null> {
  const rows = await prisma.$queryRaw<{ status: "queued" | "failed" }[]>`
    UPDATE extraction_runs
    SET status = CASE WHEN ${input.permanent}::boolean OR attempt >= attempt_limit
                      THEN 'failed'::run_status ELSE 'queued'::run_status END,
        available_at = CASE WHEN ${input.permanent}::boolean OR attempt >= attempt_limit
                            THEN available_at
                            ELSE now() + make_interval(secs => ${input.backoffSeconds}::double precision) END,
        completed_at = CASE WHEN ${input.permanent}::boolean OR attempt >= attempt_limit THEN now() ELSE NULL END,
        last_error = ${input.error}, worker_id = NULL, lease_expires_at = NULL
    WHERE id = ${input.runId}::uuid AND attempt = ${input.attempt}::int
      AND worker_id = ${input.workerId} AND status = 'extracting'
    RETURNING status`;
  return rows[0]?.status ?? null;
}

/** Boot sweep: expire every lease held by another worker identity (single-worker deployment). */
export async function expireForeignLeases(prisma: PrismaClient, selfWorkerId: string): Promise<number> {
  return prisma.$executeRaw`
    UPDATE extraction_runs SET lease_expires_at = now()
    WHERE status = 'extracting' AND worker_id IS DISTINCT FROM ${selfWorkerId}`;
}

/** Moves expired extracting runs back to queued, or to failed when attempts are exhausted. */
export async function expireLeases(prisma: PrismaClient): Promise<{ requeued: number; failed: number }> {
  const rows = await prisma.$queryRaw<{ status: "queued" | "failed" }[]>`
    UPDATE extraction_runs
    SET status = CASE WHEN attempt < attempt_limit THEN 'queued'::run_status ELSE 'failed'::run_status END,
        available_at = now(),
        completed_at = CASE WHEN attempt < attempt_limit THEN NULL ELSE now() END,
        last_error = 'lease expired', worker_id = NULL, lease_expires_at = NULL
    WHERE status = 'extracting' AND lease_expires_at < now()
    RETURNING status`;
  return {
    requeued: rows.filter((r) => r.status === "queued").length,
    failed: rows.filter((r) => r.status === "failed").length,
  };
}

/** Run ids that are queued and due; the reconciler pushes these to BullMQ. */
export async function findDispatchableRuns(prisma: PrismaClient): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM extraction_runs WHERE status = 'queued' AND available_at <= now() ORDER BY available_at`;
  return rows.map((r) => r.id);
}

/**
 * Requeues failed runs of documents' CURRENT versions whose last error starts with
 * `errorPrefix` (for example a missing API key that has since been configured).
 * Like a manual retry, it extends the attempt budget instead of resetting `attempt`.
 */
export async function requeueFailedRunsByError(
  prisma: PrismaClient,
  errorPrefix: string,
  extraAttempts: number,
): Promise<number> {
  return prisma.$executeRaw`
    UPDATE extraction_runs r
    SET status = 'queued', available_at = now(), attempt_limit = r.attempt + ${extraAttempts}::int,
        last_error = NULL, completed_at = NULL, worker_id = NULL, lease_expires_at = NULL
    FROM document_versions v
    JOIN documents d ON d.current_version_id = v.id
    WHERE r.version_id = v.id AND r.status = 'failed' AND starts_with(r.last_error, ${errorPrefix})`;
}
