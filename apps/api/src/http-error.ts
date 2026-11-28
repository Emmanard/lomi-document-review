import type { ErrorRequestHandler, RequestHandler } from "express";
import { MulterError } from "multer";
import { ZodError } from "zod";
import { ExtractionInProgressError, NotFoundError } from "@lomi/db";
import type { ApiError, Logger } from "@lomi/shared";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ error: "NOT_FOUND", message: "Route not found" } satisfies ApiError);
};

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, _req, res, _next) => {
    const send = (status: number, error: string, message: string): void => {
      res.status(status).json({ error, message } satisfies ApiError);
    };
    if (err instanceof HttpError) return send(err.status, err.code, err.message);
    if (err instanceof NotFoundError) return send(404, "NOT_FOUND", err.message);
    if (err instanceof ExtractionInProgressError) return send(409, "EXTRACTION_IN_PROGRESS", err.message);
    if (err instanceof ZodError) {
      const detail = err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
      return send(400, "VALIDATION_ERROR", detail);
    }
    if (err instanceof MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") return send(413, "FILE_TOO_LARGE", "File exceeds the 10 MB limit");
      return send(400, "VALIDATION_ERROR", err.message);
    }
    logger.error("unhandled request error", { error: err instanceof Error ? err.message : String(err) });
    return send(500, "INTERNAL", "Internal server error");
  };
}
