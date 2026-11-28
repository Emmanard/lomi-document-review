import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { documentTypeSchema, type Logger } from "@lomi/shared";
import type { PrismaClient } from "./client.js";
import { createDocument } from "./documents.js";

const manifestSchema = z.array(
  z.object({
    id: z.string().min(1),
    type: documentTypeSchema,
    title: z.string().min(1),
    versions: z.array(z.object({ version: z.number().int(), file: z.string().min(1) })).min(1),
  }),
);

/** Idempotent: inserts version 1 of each manifest document with a queued run; existing ids are skipped. */
export async function seedFixtures(
  prisma: PrismaClient,
  fixturesDir: string,
  logger: Logger,
  opts: { attemptLimit?: number } = {},
): Promise<{ inserted: string[]; skipped: string[] }> {
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(join(fixturesDir, "documents.json"), "utf8")));
  const inserted: string[] = [];
  const skipped: string[] = [];
  for (const doc of manifest) {
    const v1 = doc.versions.find((v) => v.version === 1);
    if (!v1) throw new Error(`Manifest entry ${doc.id} has no version 1`);
    const pdf = new Uint8Array(readFileSync(join(fixturesDir, v1.file)));
    const created = await createDocument(
      prisma,
      { id: doc.id, type: doc.type, title: doc.title, filename: v1.file.split("/").pop() ?? v1.file, pdf },
      { ifNotExists: true, ...(opts.attemptLimit !== undefined ? { attemptLimit: opts.attemptLimit } : {}) },
    );
    (created ? inserted : skipped).push(doc.id);
  }
  logger.info("seed complete", { inserted, skipped });
  return { inserted, skipped };
}
