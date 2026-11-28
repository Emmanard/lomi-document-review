import type {
  DocumentDetail,
  DocumentListItem,
  ProgressCounts,
  ReviewView,
  RunStatus,
  ValueView,
} from "@lomi/shared";
import { deriveValueStatus, effectiveValue } from "@lomi/shared";
import type { PrismaClient } from "./client.js";
import { NotFoundError } from "./errors.js";

const emptyProgress = (): ProgressCounts => ({ pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: 0 });

/** Mutually exclusive progress buckets per version, from each value's latest review. */
export async function getProgressForVersions(
  prisma: PrismaClient,
  versionIds: string[],
): Promise<Map<string, ProgressCounts>> {
  const out = new Map<string, ProgressCounts>();
  if (versionIds.length === 0) return out;
  const rows = await prisma.$queryRaw<
    { version_id: string; total: number; pending: number; carried: number; approved: number; corrected: number }[]
  >`
    WITH latest AS (
      SELECT DISTINCT ON (r.value_id) r.value_id, r.action, r.carried_from_review_id
      FROM reviews r JOIN extracted_values v ON v.id = r.value_id
      WHERE v.version_id = ANY(${versionIds}::uuid[])
      ORDER BY r.value_id, r.created_at DESC, r.id DESC
    )
    SELECT v.version_id,
      count(*)::int AS total,
      (count(*) FILTER (WHERE l.value_id IS NULL))::int AS pending,
      (count(*) FILTER (WHERE l.carried_from_review_id IS NOT NULL))::int AS carried,
      (count(*) FILTER (WHERE l.carried_from_review_id IS NULL AND l.action = 'approved'))::int AS approved,
      (count(*) FILTER (WHERE l.carried_from_review_id IS NULL AND l.action = 'corrected'))::int AS corrected
    FROM extracted_values v LEFT JOIN latest l ON l.value_id = v.id
    WHERE v.version_id = ANY(${versionIds}::uuid[])
    GROUP BY v.version_id`;
  for (const r of rows) {
    out.set(r.version_id, {
      pending: r.pending,
      approved: r.approved,
      corrected: r.corrected,
      carriedOver: r.carried,
      total: r.total,
    });
  }
  return out;
}

export async function listDocuments(prisma: PrismaClient): Promise<DocumentListItem[]> {
  const docs = await prisma.document.findMany({
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      title: true,
      type: true,
      currentVersion: {
        select: { id: true, versionNumber: true, run: { select: { status: true, lastError: true } } },
      },
    },
  });
  const progress = await getProgressForVersions(
    prisma,
    docs.flatMap((d) => (d.currentVersion ? [d.currentVersion.id] : [])),
  );
  return docs.flatMap((d) => {
    const v = d.currentVersion;
    if (!v?.run) return [];
    return [
      {
        id: d.id,
        title: d.title,
        type: d.type,
        currentVersion: v.versionNumber,
        status: v.run.status,
        progress: progress.get(v.id) ?? emptyProgress(),
        lastError: v.run.lastError,
      },
    ];
  });
}

interface ReviewRow {
  valueId: string;
  action: "approved" | "corrected";
  correctedValue: string | null;
  note: string | null;
  carriedFromReviewId: string | null;
  createdAt: Date;
  carriedFrom: { value: { version: { versionNumber: number } } } | null;
}

async function latestReviews(prisma: PrismaClient, valueIds: string[]): Promise<Map<string, ReviewRow>> {
  const out = new Map<string, ReviewRow>();
  if (valueIds.length === 0) return out;
  const rows = await prisma.review.findMany({
    where: { valueId: { in: valueIds } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      valueId: true,
      action: true,
      correctedValue: true,
      note: true,
      carriedFromReviewId: true,
      createdAt: true,
      carriedFrom: { select: { value: { select: { version: { select: { versionNumber: true } } } } } },
    },
  });
  for (const r of rows) out.set(r.valueId, r); // ascending order: the last one wins
  return out;
}

const toReviewView = (r: ReviewRow): ReviewView => ({
  action: r.action,
  correctedValue: r.correctedValue,
  note: r.note,
  createdAt: r.createdAt.toISOString(),
  carriedFrom: r.carriedFrom?.value.version.versionNumber ?? null,
});


const valueInclude = {
  previous: { select: { id: true, value: true, version: { select: { versionNumber: true } } } },
} as const;

interface ValueRowWithPrevious {
  id: string;
  field: string;
  fieldType: string;
  rawValue: string | null;
  value: string | null;
  evidence: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  gapReason: string | null;
  previous: { id: string; value: string | null; version: { versionNumber: number } } | null;
}

async function toValueViews(prisma: PrismaClient, values: ValueRowWithPrevious[]): Promise<ValueView[]> {
  const reviews = await latestReviews(prisma, [
    ...values.map((v) => v.id),
    ...values.flatMap((v) => (v.previous ? [v.previous.id] : [])),
  ]);
  return values.map((v) => {
    const latest = reviews.get(v.id) ?? null;
    const prevReview = v.previous ? (reviews.get(v.previous.id) ?? null) : null;
    return {
      id: v.id,
      field: v.field,
      fieldType: v.fieldType,
      rawValue: v.rawValue,
      value: v.value,
      evidence: v.evidence,
      evidenceStart: v.evidenceStart,
      evidenceEnd: v.evidenceEnd,
      gapReason: v.gapReason,
      status: deriveValueStatus(latest),
      effectiveValue: effectiveValue(v.value, latest),
      review: latest ? toReviewView(latest) : null,
      previous: v.previous
        ? {
            value: v.previous.value,
            version: v.previous.version.versionNumber,
            review: prevReview ? toReviewView(prevReview) : null,
          }
        : null,
    };
  });
}

/** One value as the API shows it (used as the response of the review endpoint). */
export async function getValueView(prisma: PrismaClient, valueId: string): Promise<ValueView> {
  const row = await prisma.extractedValue.findUnique({ where: { id: valueId }, include: valueInclude });
  if (!row) throw new NotFoundError(`Value ${valueId} not found`);
  const [view] = await toValueViews(prisma, [row]);
  if (!view) throw new NotFoundError(`Value ${valueId} not found`);
  return view;
}

/** Progress buckets for a document version (default: current). */
export async function getProgress(
  prisma: PrismaClient,
  documentId: string,
  versionNumber?: number,
): Promise<ProgressCounts> {
  const doc = await prisma.document.findUnique({
    where: { id: documentId },
    select: { currentVersion: { select: { versionNumber: true } } },
  });
  if (!doc?.currentVersion) throw new NotFoundError(`Document ${documentId} not found`);
  const wanted = versionNumber ?? doc.currentVersion.versionNumber;
  const version = await prisma.documentVersion.findUnique({
    where: { documentId_versionNumber: { documentId, versionNumber: wanted } },
    select: { id: true },
  });
  if (!version) throw new NotFoundError(`Version ${wanted} of document ${documentId} not found`);
  return (await getProgressForVersions(prisma, [version.id])).get(version.id) ?? emptyProgress();
}

/** Document detail for a version (default: current). Values are unordered; the caller sorts them. */
export async function getDocumentDetail(
  prisma: PrismaClient,
  documentId: string,
  versionNumber?: number,
): Promise<DocumentDetail> {
  const doc = await prisma.document.findUnique({
    where: { id: documentId },
    select: {
      id: true,
      type: true,
      title: true,
      currentVersion: { select: { versionNumber: true } },
      versions: {
        orderBy: { versionNumber: "asc" },
        select: { id: true, versionNumber: true, createdAt: true, parsedText: true, run: true },
      },
    },
  });
  if (!doc?.currentVersion) throw new NotFoundError(`Document ${documentId} not found`);

  const currentNumber = doc.currentVersion.versionNumber;
  const wanted = versionNumber ?? currentNumber;
  const version = doc.versions.find((v) => v.versionNumber === wanted);
  if (!version?.run) throw new NotFoundError(`Version ${wanted} of document ${documentId} not found`);

  const values = await prisma.extractedValue.findMany({
    where: { versionId: version.id },
    include: valueInclude,
  });
  const views = await toValueViews(prisma, values);

  const status: RunStatus = version.run.status;
  return {
    id: doc.id,
    type: doc.type,
    title: doc.title,
    currentVersion: currentNumber,
    versions: doc.versions.map((v) => ({
      number: v.versionNumber,
      status: v.run?.status ?? "queued",
      createdAt: v.createdAt.toISOString(),
    })),
    version: {
      number: wanted,
      status,
      attempt: version.run.attempt,
      lastError: version.run.lastError,
      canRetry: status === "failed" && wanted === currentNumber,
    },
    text: version.parsedText,
    values: views,
  };
}
