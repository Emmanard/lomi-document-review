import type { PrismaClient } from "./client.js";
import { NotFoundError, VersionNotCurrentError } from "./errors.js";

export interface ReviewInput {
  action: "approved" | "corrected";
  correctedValue?: string | null;
  note?: string | null;
}

/**
 * Appends a review to a value of the document's current version. Reviews are
 * append-only: a correction never replaces the extracted value, it lives beside it.
 * The document row is locked so a concurrent new-version upload cannot interleave.
 */
export async function reviewValue(prisma: PrismaClient, valueId: string, input: ReviewInput): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const value = await tx.extractedValue.findUnique({
      where: { id: valueId },
      select: { id: true, versionId: true, version: { select: { documentId: true } } },
    });
    if (!value) throw new NotFoundError(`Value ${valueId} not found`);

    const documentId = value.version.documentId;
    await tx.$queryRaw`SELECT id FROM documents WHERE id = ${documentId} FOR UPDATE`;
    const doc = await tx.document.findUniqueOrThrow({ where: { id: documentId }, select: { currentVersionId: true } });
    if (doc.currentVersionId !== value.versionId) throw new VersionNotCurrentError();

    await tx.review.create({
      data: {
        valueId,
        action: input.action,
        correctedValue: input.action === "corrected" ? (input.correctedValue ?? null) : null,
        note: input.note ?? null,
      },
    });
  });
}
