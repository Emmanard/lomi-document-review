import type { PreviousView, ValueView } from "@lomi/shared";

/** Short text for how the previous version's value was reviewed. */
function reviewWord(prev: PreviousView): string {
  const r = prev.review;
  if (!r) return "not reviewed";
  if (r.action === "corrected") return `corrected to ${r.correctedValue ?? "(empty)"}`;
  return prev.value === null ? "confirmed missing" : "approved";
}

/** "Previous: 2025-10-14 (approved, v1)". Null when there is no previous value. */
export function previousText(prev: PreviousView | null): string | null {
  if (!prev) return null;
  const value = prev.value ?? "no value";
  return `Previous: ${value} (${reviewWord(prev)}, v${prev.version})`;
}

/** Show the previous value when it differs from the current one or the value still needs a decision. */
export function showPrevious(v: ValueView): boolean {
  if (!v.previous) return false;
  return v.status === "pending" || v.previous.value !== v.value;
}

export function carriedText(v: ValueView): string | null {
  if (v.status !== "carried_over" || v.review?.carriedFrom == null) return null;
  return `Carried over from v${v.review.carriedFrom}`;
}
