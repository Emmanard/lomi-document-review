import type { RunStatus } from "@lomi/shared";
import { runStatusLabel } from "../lib/labels";

const STYLE: Record<RunStatus, string> = {
  queued: "bg-slate-200 text-slate-700",
  extracting: "bg-blue-100 text-blue-800",
  extracted: "bg-emerald-100 text-emerald-800",
  failed: "bg-red-100 text-red-800",
};

export function StatusChip({ status }: { status: RunStatus }) {
  const busy = status === "extracting";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${STYLE[status]}`}>
      {busy ? <span className="h-2 w-2 animate-pulse rounded-full bg-blue-600" /> : null}
      {runStatusLabel(status)}
    </span>
  );
}
