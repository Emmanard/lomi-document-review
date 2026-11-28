import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { documentTypeSchema, fieldTypeSchema, type DocumentType, type FieldType } from "./enums.js";

export interface FieldSpec {
  field: string;
  type: FieldType;
}

export type FieldConfig = Record<DocumentType, FieldSpec[]>;

const fieldConfigSchema = z.record(
  documentTypeSchema,
  z.array(z.object({ field: z.string().min(1), type: fieldTypeSchema })).min(1),
);

/** Fixtures directory: FIXTURES_DIR if set, otherwise <repo root>/fixtures relative to this package. */
export function fixturesDir(): string {
  if (process.env["FIXTURES_DIR"]) return resolve(process.env["FIXTURES_DIR"]);
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "../../../fixtures");
}

export function loadFieldConfig(dir: string = fixturesDir()): FieldConfig {
  const raw: unknown = JSON.parse(readFileSync(join(dir, "expected-fields.json"), "utf8"));
  const parsed = fieldConfigSchema.parse(raw);
  for (const t of documentTypeSchema.options) {
    if (!parsed[t]) throw new Error(`expected-fields.json has no entry for type ${t}`);
  }
  return parsed as FieldConfig;
}
