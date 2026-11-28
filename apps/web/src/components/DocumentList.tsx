import type { DocumentListItem } from "@lomi/shared";
import { api } from "../api";
import { useResource } from "../hooks";
import { shortRunMessage } from "../lib/messages";
import { shouldPollList } from "../lib/poll";
import { needsAttention, sortDocuments } from "../lib/sort";
import { progressSentence } from "../lib/visual";
import { EYEBROW } from "../ui";
import { ProgressBar } from "./ProgressBar";
import { StatusChip } from "./StatusChip";
import { UploadForm } from "./UploadForm";

const TYPE_NAME = { invoice: "Invoice", lease: "Lease", market_report: "Market report" } as const;

/** One document row. Always shows the extraction status chip (with its text label). */
export function Card({ d }: { d: DocumentListItem }) {
  const failed = d.status === "failed";
  const runMessage = shortRunMessage(d.lastError, d.status); // plain language; the raw text is on the detail page
  return (
    <li>
      <a
        href={`#/doc/${encodeURIComponent(d.id)}`}
        className="block rounded-card bg-surface p-4 transition-shadow hover:shadow-lift sm:p-5"
      >
        <span className="flex items-start justify-between gap-3">
          <span className="min-w-0">
            <span className="block break-words text-lg font-semibold tracking-tight">{d.title}</span>
            <span className="mt-0.5 block text-sm text-muted">
              {TYPE_NAME[d.type]} · version {d.currentVersion}
            </span>
          </span>
          <StatusChip status={d.status} />
        </span>

        <span className="mt-4 block">
          <ProgressBar counts={d.progress} status={d.status} />
        </span>
        <span className="mt-2 block text-sm font-medium">{progressSentence(d.progress, d.status)}</span>

        {failed ? <span className="mt-1 block text-sm font-semibold text-bad-ink">Open to retry</span> : null}
        {runMessage ? <span className="mt-1 block break-words text-sm text-bad-ink">{runMessage}</span> : null}
      </a>
    </li>
  );
}

export function DocumentList({ onOpen }: { onOpen: (id: string) => void }) {
  const { data, error, loading } = useResource(api.listDocuments, "list", shouldPollList);
  const docs = data ? sortDocuments(data) : [];
  const attention = docs.filter(needsAttention).length;

  return (
    <div className="space-y-8">
      <header>
        <span className={EYEBROW}>Review queue</span>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">Documents</h1>
        {data ? (
          <p className="mt-1 text-base text-muted">
            {docs.length === 0
              ? "No documents yet"
              : attention > 0
                ? `${attention} of ${docs.length} need your attention`
                : "Nothing needs your attention"}
          </p>
        ) : null}
      </header>

      {error ? (
        <p role="alert" className="rounded-panel bg-bad-bg p-3 text-sm text-bad-ink">
          {error}
        </p>
      ) : null}
      {loading && !data ? <p className="text-muted">Loading...</p> : null}

      <ul className="space-y-3">
        {docs.map((d) => (
          <Card key={d.id} d={d} />
        ))}
      </ul>

      <UploadForm onUploaded={onOpen} />
    </div>
  );
}
