import { randomUUID } from "node:crypto";
import type { DocumentType } from "@lomi/shared";
import type { Prisma, PrismaClient } from "./client.js";
import { ExtractionInProgressError, NotFoundError } from "./errors.js";

type Tx = Prisma.TransactionClient;

export interface CreatedVersion {
  documentId: string;
  versionId: string;
  versionNumber: number;
  runId: string;
}

async function insertVersionAndRun(
  tx: Tx,
  documentId: string,
  versionNumber: number,
  filename: string,
  pdf: Uint8Array<ArrayBuffer>,
  attemptLimit?: number,
): Promise<CreatedVersion> {
  const version = await tx.documentVersion.create({
    data: { documentId, versionNumber, filename, pdf },
    select: { id: true },
  });
  const run = await tx.extractionRun.create({
    data: { versionId: version.id, ...(attemptLimit !== undefined ? { attemptLimit } : {}) },
    select: { id: true },
  });
  await tx.document.update({ where: { id: documentId }, data: { currentVersionId: version.id } });
  return { documentId, versionId: version.id, versionNumber, runId: run.id };
}

export interface NewDocument {
  id?: string;
  type: DocumentType;
  title: string;
  filename: string;
  pdf: Uint8Array<ArrayBuffer>;
}

/**
 * Creates a document with version 1 and a queued run in one transaction.
 * With `ifNotExists`, an existing document id is left untouched and null is returned (seeding).
 */
export async function createDocument(
  prisma: PrismaClient,
  doc: NewDocument,
  opts: { ifNotExists?: boolean; /** Attempt budget for the run (MAX_ATTEMPTS); the column default applies when omitted. */ attemptLimit?: number } = {},
): Promise<CreatedVersion | null> {
  const id = doc.id ?? `doc-${randomUUID()}`;
  return prisma.$transaction(async (tx) => {
    const inserted = await tx.$executeRaw`
      INSERT INTO documents (id, type, title)
      VALUES (${id}, ${doc.type}::document_type, ${doc.title})
      ON CONFLICT (id) DO NOTHING`;
    if (inserted === 0) {
      if (opts.ifNotExists) return null;
      throw new Error(`Document ${id} already exists`);
    }
    return insertVersionAndRun(tx, id, 1, doc.filename, doc.pdf, opts.attemptLimit);
  });
}

/**
 * Adds a new version. The document row is locked first, so concurrent uploads
 * serialize: the loser sees the winner's queued run and gets ExtractionInProgressError.
 */
export async function createVersion(
  prisma: PrismaClient,
  documentId: string,
  filename: string,
  pdf: Uint8Array<ArrayBuffer>,
  opts: { attemptLimit?: number } = {},
): Promise<CreatedVersion> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM documents WHERE id = ${documentId} FOR UPDATE`;
    if (locked.length === 0) throw new NotFoundError(`Document ${documentId} not found`);

    const current = await tx.document.findUnique({
      where: { id: documentId },
      select: { currentVersion: { select: { run: { select: { status: true } } } } },
    });
    const status = current?.currentVersion?.run?.status;
    if (status === "queued" || status === "extracting") throw new ExtractionInProgressError();

    const max = await tx.documentVersion.aggregate({ where: { documentId }, _max: { versionNumber: true } });
    const next = (max._max.versionNumber ?? 0) + 1;
    return insertVersionAndRun(tx, documentId, next, filename, pdf, opts.attemptLimit);
  });
}
