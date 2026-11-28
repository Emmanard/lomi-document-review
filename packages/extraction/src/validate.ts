import type { FieldSpec } from "@lomi/shared";
import { findEvidence, rawValueInEvidence } from "./evidence.js";
import { normalize } from "./normalizers.js";
import type { RawFieldResult } from "./provider.js";

export interface ValueToStore {
  field: string;
  fieldType: string;
  rawValue: string | null;
  value: string | null;
  evidence: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  gapReason: string | null;
}

export const GAP_NOT_RETURNED = "Not returned by the model.";
export const GAP_NOT_FOUND_DEFAULT = "Field not found in document.";
export const GAP_EVIDENCE = "Evidence not found verbatim in document text.";
export const GAP_RAW_VALUE = "Value not supported by its evidence quote.";
export const GAP_UNVERIFIED = "Value could not be verified.";

const gap = (spec: FieldSpec, reason: string): ValueToStore => ({
  field: spec.field,
  fieldType: spec.type,
  rawValue: null,
  value: null,
  evidence: null,
  evidenceStart: null,
  evidenceEnd: null,
  gapReason: reason,
});

const present = (s: string | null): s is string => s !== null && s.trim().length > 0;

/**
 * Per-field validation, in order. Any failure yields a gap with a specific reason
 * and nothing else kept:
 *   1. the model reports not found
 *   2. evidence occurs verbatim in the version's text (whitespace collapsed)
 *   3. raw value occurs inside the evidence
 *   4. deterministic normalization of the raw value equals the model's normalized value
 */
export function validateField(spec: FieldSpec, result: RawFieldResult | undefined, text: string): ValueToStore {
  if (!result) return gap(spec, GAP_NOT_RETURNED);

  const { raw_value: raw, normalized_value: normalized, evidence } = result;
  if (!present(raw) || !present(normalized) || !present(evidence)) {
    return gap(spec, result.not_found_reason?.trim() || GAP_NOT_FOUND_DEFAULT);
  }

  const match = findEvidence(text, evidence);
  if (!match) return gap(spec, GAP_EVIDENCE);

  if (!rawValueInEvidence(match.verbatim, raw)) return gap(spec, GAP_RAW_VALUE);

  const computed = normalize(spec.type, raw);
  if (computed === null || computed !== normalized.trim()) return gap(spec, GAP_UNVERIFIED);

  return {
    field: spec.field,
    fieldType: spec.type,
    rawValue: raw.trim(),
    value: computed,
    evidence: match.verbatim,
    evidenceStart: match.start,
    evidenceEnd: match.end,
    gapReason: null,
  };
}

export interface BuildResult {
  values: ValueToStore[];
  /** Fields the model returned that were not requested (dropped). */
  unknownFields: string[];
  /** Fields the model returned more than once (first kept). */
  duplicateFields: string[];
}

/** One row per expected field, in expected order. Unknown fields are dropped, duplicates keep the first. */
export function buildValues(expected: FieldSpec[], results: RawFieldResult[], text: string): BuildResult {
  const known = new Set(expected.map((f) => f.field));
  const byField = new Map<string, RawFieldResult>();
  const unknownFields: string[] = [];
  const duplicateFields: string[] = [];
  for (const r of results) {
    if (!known.has(r.field)) unknownFields.push(r.field);
    else if (byField.has(r.field)) duplicateFields.push(r.field);
    else byField.set(r.field, r);
  }
  return {
    values: expected.map((spec) => validateField(spec, byField.get(spec.field), text)),
    unknownFields,
    duplicateFields,
  };
}
