import type { ValueView } from "@lomi/shared";

export interface Range {
  start: number;
  end: number;
}

/**
 * Where to highlight a value's quote in the version's text: the stored offsets when
 * they still slice out the stored evidence, otherwise a plain string search, otherwise null.
 */
export function locateEvidence(text: string | null, v: Pick<ValueView, "evidence" | "evidenceStart" | "evidenceEnd">): Range | null {
  if (!text || !v.evidence) return null;
  const { evidenceStart: s, evidenceEnd: e } = v;
  if (s !== null && e !== null && s >= 0 && e > s && e <= text.length && text.slice(s, e) === v.evidence) {
    return { start: s, end: e };
  }
  const idx = text.indexOf(v.evidence);
  return idx >= 0 ? { start: idx, end: idx + v.evidence.length } : null;
}

export interface Segments {
  before: string;
  match: string;
  after: string;
}

export function splitAround(text: string, range: Range | null): Segments {
  if (!range) return { before: text, match: "", after: "" };
  return { before: text.slice(0, range.start), match: text.slice(range.start, range.end), after: text.slice(range.end) };
}
