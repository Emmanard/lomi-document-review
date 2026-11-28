import type { ProgressCounts, RunStatus, ValueView } from "@lomi/shared";
import { isActive } from "./labels";

export type SegmentKey = "pending" | "approved" | "corrected" | "carriedOver";

export interface Segment {
  key: SegmentKey;
  label: string;
  count: number;
}

/** Non-empty progress segments in reading order: what needs doing first. */
export function progressSegments(p: ProgressCounts): Segment[] {
  const all: Segment[] = [
    { key: "pending", label: "to review", count: p.pending },
    { key: "approved", label: "approved", count: p.approved },
    { key: "corrected", label: "corrected", count: p.corrected },
    { key: "carriedOver", label: "carried over", count: p.carriedOver },
  ];
  return all.filter((s) => s.count > 0);
}

/**
 * One plain sentence for a card: "2 to review, 3 carried over". Zero counts are left out;
 * a fully reviewed document says so. Extraction status is described separately, so this
 * only speaks about review status once values exist.
 */
export function progressSentence(p: ProgressCounts, status: RunStatus): string {
  if (p.total === 0) {
    if (status === "failed") return "No values: extraction failed";
    return isActive(status) ? "Waiting for extraction" : "No values";
  }
  const parts = progressSegments(p).map((s) => `${s.count} ${s.label}`);
  return p.pending === 0 ? ["All reviewed", ...parts].join(", ") : parts.join(", ");
}

/** The same buckets the API reports, derived from a version's values (for the detail summary). */
export function countsFromValues(values: ValueView[]): ProgressCounts {
  const c: ProgressCounts = { pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: values.length };
  for (const v of values) {
    if (v.status === "pending") c.pending++;
    else if (v.status === "approved") c.approved++;
    else if (v.status === "corrected") c.corrected++;
    else c.carriedOver++;
  }
  return c;
}

export interface QuoteParts {
  before: string;
  match: string;
  after: string;
}

/** Splits a quote around the raw value so the value can be marked inside it. No match leaves the quote whole. */
export function splitQuote(evidence: string, rawValue: string | null): QuoteParts {
  const raw = rawValue?.trim();
  const idx = raw ? evidence.indexOf(raw) : -1;
  if (!raw || idx < 0) return { before: evidence, match: "", after: "" };
  return { before: evidence.slice(0, idx), match: raw, after: evidence.slice(idx + raw.length) };
}

/** "due_date" -> "Due date" for display; the raw name stays available as a tooltip. */
export function humanField(field: string): string {
  const s = field.replace(/_/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
