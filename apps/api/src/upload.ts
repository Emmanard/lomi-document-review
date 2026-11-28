import type { RequestHandler } from "express";
import multer from "multer";
import { HttpError } from "./http-error.js";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const uploadSingle: RequestHandler = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
}).single("file");

export interface ValidatedPdf {
  filename: string;
  pdf: Uint8Array<ArrayBuffer>;
}

/** Checks presence, declared mime type and the %PDF- magic bytes. */
export function requirePdf(file: Express.Multer.File | undefined): ValidatedPdf {
  if (!file) throw new HttpError(400, "VALIDATION_ERROR", "A PDF file is required in the 'file' field");
  if (file.mimetype !== "application/pdf") {
    throw new HttpError(415, "INVALID_FILE", "Only application/pdf uploads are accepted");
  }
  const head = file.buffer.subarray(0, 5).toString("latin1");
  if (head !== "%PDF-") throw new HttpError(415, "INVALID_FILE", "File content is not a PDF");
  // Copy into a plain ArrayBuffer-backed view; multer buffers may share a pooled ArrayBuffer.
  return { filename: file.originalname || "upload.pdf", pdf: new Uint8Array(file.buffer) };
}
