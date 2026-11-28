import type { DocumentListItem, ValueView } from "@lomi/shared";
import { isActive } from "./labels";

/** Failed or with pending values: the reviewer has something to do. */
export function needsAttention(d: DocumentListItem): boolean {
  return d.status === "failed" || d.progress.pending > 0;
}

function documentRank(d: DocumentListItem): number {
  if (d.status === "failed") return 0;
  if (d.status === "extracted" && d.progress.pending > 0) return 1;
  if (isActive(d.status)) return 2;
  return 3;
}

/** Rows needing attention first (failed, then pending review), then in-progress, then done. Stable otherwise. */
export function sortDocuments(docs: DocumentListItem[]): DocumentListItem[] {
  return docs
    .map((d, i) => ({ d, i }))
    .sort((a, b) => documentRank(a.d) - documentRank(b.d) || a.i - b.i)
    .map(({ d }) => d);
}

export const isGap = (v: ValueView): boolean => v.value === null;

/** pending values, then unresolved gaps, then carried over, then reviewed (approved or corrected). */
export function valueRank(v: ValueView): number {
  if (v.status === "pending") return isGap(v) ? 1 : 0;
  if (v.status === "carried_over") return 2;
  return 3;
}

export function sortValues(values: ValueView[]): ValueView[] {
  return values
    .map((v, i) => ({ v, i }))
    .sort((a, b) => valueRank(a.v) - valueRank(b.v) || a.i - b.i)
    .map(({ v }) => v);
}
