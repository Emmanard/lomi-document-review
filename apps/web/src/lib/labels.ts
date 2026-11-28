import type { ProgressCounts, RunStatus, ValueStatus } from "@lomi/shared";

export const STATUS_LABEL: Record<RunStatus, string> = {
  queued: "Queued",
  extracting: "Extracting",
  extracted: "Extracted",
  failed: "Failed",
};

export function runStatusLabel(status: RunStatus): string {
  return STATUS_LABEL[status];
}

/** Badge text for a value. Gaps are shown as "Gap" while unresolved. */
export function valueStatusLabel(status: ValueStatus, isGap: boolean): string {
  if (status === "pending") return isGap ? "Gap" : "Pending";
  if (status === "approved") return isGap ? "Confirmed missing" : "Approved";
  if (status === "corrected") return "Corrected";
  return "Carried over";
}

export function isActive(status: RunStatus): boolean {
  return status === "queued" || status === "extracting";
}

/** "2 pending, 1 approved, 0 corrected, 3 carried over", or a short note before any values exist. */
export function progressText(p: ProgressCounts, status: RunStatus): string {
  if (p.total === 0) {
    if (status === "failed") return "No values (extraction failed)";
    return isActive(status) ? "Waiting for extraction" : "No values";
  }
  return `${p.pending} pending, ${p.approved} approved, ${p.corrected} corrected, ${p.carriedOver} carried over`;
}

export function valueCountText(n: number): string {
  return n === 1 ? "1 value needs review" : `${n} values need review`;
}
