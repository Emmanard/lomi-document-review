import type { RunStatus } from "@lomi/shared";
import { runStatusLabel } from "../lib/labels";

const STYLE: Record<RunStatus, string> = {
  queued: "bg-neutral-bg text-neutral-ink",
  extracting: "bg-info-bg text-info-ink",
  extracted: "bg-ok-bg text-ok-ink",
  failed: "bg-bad-bg text-bad-ink",
};

/** Extraction status, always shown and always spelled out in words (never colour alone). */
export function StatusChip({ status }: { status: RunStatus }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${STYLE[status]}`}>
      {status === "extracting" ? (
        <span aria-hidden className="h-3 w-3 animate-spin rounded-full border-2 border-info-ink/30 border-t-info-ink" />
      ) : null}
      {runStatusLabel(status)}
    </span>
  );
}
