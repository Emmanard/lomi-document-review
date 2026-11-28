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
  const attn = needsAttention(d);
  const runMessage = shortRunMessage(d.lastError, d.status); // plain language; the raw text is on the detail page
  return (
    <li>
      <a
        href={`#/doc/${encodeURIComponent(d.id)}`}
        className={`group block rounded-card border bg-panel p-5 transition-all hover:-translate-y-0.5 hover:shadow-lift sm:p-6 ${
          attn ? "border-seg-pending/50" : "border-line"
        }`}
      >
        <span className="flex items-start justify-between gap-3">
          <span className="min-w-0">
            <span className="block break-words text-lg font-semibold tracking-tight">{d.title}</span>
            <span className="mt-1 block font-mono text-xs text-muted">
              {TYPE_NAME[d.type]} · version {d.currentVersion}
            </span>
          </span>
          <StatusChip status={d.status} />
        </span>

        <span className="mt-4 block">
          <ProgressBar counts={d.progress} status={d.status} />
        </span>
        <span className="mt-2 flex items-center justify-between gap-2 text-sm font-medium">
          <span>{progressSentence(d.progress, d.status)}</span>
          <span aria-hidden className="text-muted transition-transform group-hover:translate-x-1">&rarr;</span>
        </span>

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
    <div className="space-y-10">
      <header className="text-center">
        <span className={EYEBROW}>/review-queue</span>
        <h1 className="mx-auto mt-5 max-w-2xl text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
          <span className="text-ink/45">Trust nothing unchecked.</span>
          <br />
          Review every value.
        </h1>
        {data ? (
          <p
            className={`mx-auto mt-5 inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-semibold ${
              docs.length > 0 && attention === 0 ? "bg-ok-bg text-ok-ink" : attention > 0 ? "bg-warn-bg text-warn-ink" : "bg-neutral-bg text-neutral-ink"
            }`}
          >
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

      <ul className="grid gap-4 sm:grid-cols-2">
        {docs.map((d) => (
          <Card key={d.id} d={d} />
        ))}
      </ul>

      <UploadForm onUploaded={onOpen} />
    </div>
  );
}
