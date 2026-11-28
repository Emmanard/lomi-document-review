import { collapseWhitespace, collapseWithMap } from "./text.js";

export interface EvidenceMatch {
  /** Offsets into the ORIGINAL text; text.slice(start, end) is the verbatim passage. */
  start: number;
  end: number;
  verbatim: string;
}

/**
 * Finds the evidence quote in the document text. Both sides are compared with
 * whitespace runs collapsed; case and punctuation must match exactly. The first
 * occurrence wins. Returns null when the quote does not occur.
 */
export function findEvidence(text: string, evidence: string): EvidenceMatch | null {
  const needle = collapseWhitespace(evidence);
  if (needle.length === 0) return null;
  const haystack = collapseWithMap(text);
  const idx = haystack.text.indexOf(needle);
  if (idx < 0) return null;
  const start = haystack.map[idx];
  const last = haystack.map[idx + needle.length - 1];
  if (start === undefined || last === undefined) return null;
  const end = last + 1;
  return { start, end, verbatim: text.slice(start, end) };
}

/** The raw value must occur inside its evidence quote (whitespace collapsed on both sides). */
export function rawValueInEvidence(evidence: string, rawValue: string): boolean {
  const raw = collapseWhitespace(rawValue);
  if (raw.length === 0) return false;
  return collapseWhitespace(evidence).includes(raw);
}
