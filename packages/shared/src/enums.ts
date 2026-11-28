import { z } from "zod";

export const documentTypeSchema = z.enum(["invoice", "lease", "market_report"]);
export type DocumentType = z.infer<typeof documentTypeSchema>;

export const runStatusSchema = z.enum(["queued", "extracting", "extracted", "failed"]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const fieldTypeSchema = z.enum(["string", "date", "money", "number", "percent"]);
export type FieldType = z.infer<typeof fieldTypeSchema>;

export const reviewActionSchema = z.enum(["approved", "corrected"]);
export type ReviewAction = z.infer<typeof reviewActionSchema>;

export type ValueStatus = "pending" | "approved" | "corrected" | "carried_over";
