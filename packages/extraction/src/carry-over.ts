import { collapseWhitespace } from "./text.js";

/** A review as needed to copy it forward. */
export interface ReviewSnapshot {
  id: string;
  action: "approved" | "corrected";
  correctedValue: string | null;
  note: string | null;
}

/** A value of the base version (the latest earlier extracted version) with its latest review. */
export interface BaseValue {
  id: string;
  field: string;
  /** Original extracted normalized value (never the reviewer's correction). Null for a gap. */
  value: string | null;
  evidence: string | null;
  review: ReviewSnapshot | null;
}

/** A freshly extracted value of the new version. */
export interface NewValue {
  field: string;
  value: string | null;
  evidence: string | null;
}

export interface CarryDecision {
  field: string;
  /** Always set when the base version has a value for the field. */
  previousValueId: string | null;
  /** Set only when the review should be copied onto the new value. */
  carryReview: ReviewSnapshot | null;
}

/** Number of (possibly overlapping) occurrences of `needle` in `haystack`. */
export function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + 1)) count++;
  return count;
}

/**
 * Is the evidence unchanged between versions? With o and n the whitespace-normalized
 * old and new quotes and T the whitespace-normalized new text: o must still occur in
 * T, and either the quotes agree (equal, or one contains the other, which covers a
 * bare versus a label-inclusive quote of the same span) or o occurs exactly once in T.
 * Containment and equality win over counting, so a value that legitimately appears
 * twice in the new text is not wrongly sent back to review.
 */
export function evidenceUnchanged(oldEvidence: string | null, newEvidence: string | null, newText: string): boolean {
  if (oldEvidence === null || newEvidence === null) return false;
  const o = collapseWhitespace(oldEvidence);
  const n = collapseWhitespace(newEvidence);
  const t = collapseWhitespace(newText);
  if (o.length === 0 || n.length === 0) return false;
  if (!t.includes(o)) return false;
  return n === o || n.includes(o) || o.includes(n) || countOccurrences(t, o) === 1;
}

/** Should the base value's review be carried onto the new value? Gaps never carry. */
export function shouldCarryOver(base: BaseValue, next: NewValue, newText: string): boolean {
  if (base.value === null || base.evidence === null) return false; // old gap
  if (next.value === null || next.evidence === null) return false; // new gap
  if (!base.review) return false;
  if (base.value !== next.value) return false; // compare ORIGINAL extracted values
  return evidenceUnchanged(base.evidence, next.evidence, newText);
}

/**
 * Decides, per new value, its previous value and whether the base review is carried.
 * Pure: the caller supplies the base snapshot and persists the result.
 */
export function planCarryOver(base: BaseValue[], next: NewValue[], newText: string): CarryDecision[] {
  const byField = new Map(base.map((b) => [b.field, b]));
  return next.map((n) => {
    const b = byField.get(n.field);
    if (!b) return { field: n.field, previousValueId: null, carryReview: null };
    return {
      field: n.field,
      previousValueId: b.id,
      carryReview: shouldCarryOver(b, n, newText) ? b.review : null,
    };
  });
}
