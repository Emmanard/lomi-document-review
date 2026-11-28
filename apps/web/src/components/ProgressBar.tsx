import type { ProgressCounts, RunStatus } from "@lomi/shared";
import { progressText } from "../lib/labels";
import { progressSegments, type SegmentKey } from "../lib/visual";

const SEGMENT_BG: Record<SegmentKey, string> = {
  pending: "bg-seg-pending",
  approved: "bg-seg-approved",
  corrected: "bg-seg-corrected",
  carriedOver: "bg-seg-carried",
};

/** Segmented bar of the review buckets. Zero-count segments are not drawn. */
export function ProgressBar({ counts, status }: { counts: ProgressCounts; status: RunStatus }) {
  const segments = progressSegments(counts);
  return (
    <div
      role="img"
      aria-label={progressText(counts, status)}
      className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-neutral-bg"
    >
      {segments.map((s) => (
        <span key={s.key} className={`h-full ${SEGMENT_BG[s.key]}`} style={{ flexGrow: s.count, flexBasis: 0 }} />
      ))}
    </div>
  );
}

/** Text legend with swatches, so the bar's colours are always paired with words. */
export function ProgressLegend({ counts }: { counts: ProgressCounts }) {
  const segments = progressSegments(counts);
  if (segments.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {segments.map((s) => (
        <li key={s.key} className="inline-flex items-center gap-1.5">
          <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${SEGMENT_BG[s.key]}`} />
          <span className="font-semibold">{s.count}</span> {s.label}
        </li>
      ))}
    </ul>
  );
}
