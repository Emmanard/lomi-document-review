import express, { type Express } from "express";
import { z } from "zod";
import {
  createDocument,
  createVersion,
  getDocumentDetail,
  listDocuments,
  type PrismaClient,
} from "@lomi/db";
import {
  documentTypeSchema,
  type DocumentDetail,
  type FieldConfig,
  type Logger,
  type UploadResponse,
} from "@lomi/shared";
import { errorHandler, notFoundHandler } from "./http-error.js";
import { requirePdf, uploadSingle } from "./upload.js";

export interface AppDeps {
  prisma: PrismaClient;
  fieldConfig: FieldConfig;
  /** Pushes a wake-up message for a run. Failures are logged; the worker's reconciler is the safety net. */
  enqueue: (runId: string) => Promise<void>;
  logger: Logger;
}

const ENQUEUE_TIMEOUT_MS = 1500;

const uploadBody = z.object({
  type: documentTypeSchema,
  title: z.string().trim().min(1).max(200).optional(),
});
const idParam = z.object({ id: z.string().min(1) });
const detailQuery = z.object({ version: z.coerce.number().int().positive().optional() });

export function createApp(deps: AppDeps): Express {
  const { prisma, logger } = deps;
  const app = express();
  app.disable("x-powered-by");

  const tryEnqueue = async (runId: string): Promise<void> => {
    try {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("enqueue timed out")), ENQUEUE_TIMEOUT_MS);
      });
      try {
        await Promise.race([deps.enqueue(runId), timeout]);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      logger.warn("enqueue failed; reconciler will pick the run up", {
        runId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/documents", uploadSingle, async (req, res) => {
    const body = uploadBody.parse(req.body);
    const { filename, pdf } = requirePdf(req.file);
    const created = await createDocument(prisma, {
      type: body.type,
      title: body.title ?? filename.replace(/\.pdf$/i, ""),
      filename,
      pdf,
    });
    if (!created) throw new Error("document creation returned no row");
    await tryEnqueue(created.runId);
    const out: UploadResponse = {
      documentId: created.documentId,
      versionId: created.versionId,
      versionNumber: created.versionNumber,
      status: "queued",
    };
    res.status(202).json(out);
  });

  app.post("/documents/:id/versions", uploadSingle, async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { filename, pdf } = requirePdf(req.file);
    const created = await createVersion(prisma, id, filename, pdf);
    await tryEnqueue(created.runId);
    const out: UploadResponse = {
      documentId: created.documentId,
      versionId: created.versionId,
      versionNumber: created.versionNumber,
      status: "queued",
    };
    res.status(202).json(out);
  });

  app.get("/documents", async (_req, res) => {
    res.json(await listDocuments(prisma));
  });

  app.get("/documents/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { version } = detailQuery.parse(req.query);
    const detail = await getDocumentDetail(prisma, id, version);
    res.json(sortValues(detail, deps.fieldConfig));
  });

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}

/** Orders values by the configured field order; unknown fields go last. */
function sortValues(detail: DocumentDetail, config: FieldConfig): DocumentDetail {
  const order = new Map(config[detail.type].map((f, i) => [f.field, i]));
  const rank = (field: string): number => order.get(field) ?? Number.MAX_SAFE_INTEGER;
  return { ...detail, values: [...detail.values].sort((a, b) => rank(a.field) - rank(b.field)) };
}
