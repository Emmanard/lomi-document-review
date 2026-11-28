import { api } from "../api";
import { useResource } from "../hooks";
import { progressText } from "../lib/labels";
import { shouldPollList } from "../lib/poll";
import { needsAttention, sortDocuments } from "../lib/sort";
import { StatusChip } from "./StatusChip";
import { UploadForm } from "./UploadForm";
import type { DocumentListItem } from "@lomi/shared";

const TYPE_NAME = { invoice: "Invoice", lease: "Lease", market_report: "Market report" } as const;

function barColor(d: DocumentListItem): string {
  if (d.status === "failed") return "bg-red-500";
  if (d.progress.pending > 0) return "bg-amber-500";
  if (d.status === "queued" || d.status === "extracting") return "bg-blue-500";
  return "bg-emerald-500";
}

function Row({ d }: { d: DocumentListItem }) {
  const attention = needsAttention(d);
  return (
    <li>
      <a href={`#/doc/${encodeURIComponent(d.id)}`} className="flex overflow-hidden rounded-lg border border-slate-200 bg-white hover:border-slate-400">
        <span className={`w-1.5 shrink-0 ${barColor(d)}`} />
        <span className="flex flex-1 flex-wrap items-center gap-x-4 gap-y-1 p-4">
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{d.title}</span>
            <span className="block text-sm text-slate-500">{TYPE_NAME[d.type]} · version {d.currentVersion}</span>
            <span className="mt-1 block text-sm text-slate-700">{progressText(d.progress, d.status)}</span>
            {d.lastError ? <span className="mt-1 block text-sm text-red-700">{d.lastError}</span> : null}
          </span>
          <span className="flex flex-col items-end gap-1.5">
            <StatusChip status={d.status} />
            {d.status === "failed" ? (
              <span className="text-xs font-semibold text-red-700">Failed: open to retry</span>
            ) : d.progress.pending > 0 ? (
              <span className="text-xs font-semibold text-amber-700">{d.progress.pending} to review</span>
            ) : attention ? null : (
              <span className="text-xs text-slate-500">Nothing to do</span>
            )}
          </span>
        </span>
      </a>
    </li>
  );
}

export function DocumentList({ onOpen }: { onOpen: (id: string) => void }) {
  const { data, error, loading } = useResource(api.listDocuments, "list", shouldPollList);
  const docs = data ? sortDocuments(data) : [];
  const attention = docs.filter(needsAttention).length;

  return (
    <div className="space-y-6">
      <section>
        <h1 className="text-2xl font-bold">Documents</h1>
        {data ? (
          <p className={`mt-1 text-sm font-medium ${attention > 0 ? "text-amber-700" : "text-emerald-700"}`}>
            {attention > 0
              ? `${attention} of ${docs.length} documents need your attention`
              : docs.length > 0
                ? "Nothing needs your attention"
                : "No documents yet"}
          </p>
        ) : null}
      </section>

      {error ? <p role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p> : null}
      {loading && !data ? <p className="text-slate-500">Loading...</p> : null}

      <ul className="space-y-3">
        {docs.map((d) => (
          <Row key={d.id} d={d} />
        ))}
      </ul>

      <UploadForm onUploaded={onOpen} />
    </div>
  );
}
