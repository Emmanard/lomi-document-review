import { useEffect, useMemo, useRef, useState } from "react";
import type { ReviewRequest } from "@lomi/shared";
import { api } from "../api";
import { useResource } from "../hooks";
import { bannerFor, type BannerTone } from "../lib/banner";
import { runStatusLabel } from "../lib/labels";
import { describeApiError, type UserMessage } from "../lib/messages";
import { shouldPollDetail } from "../lib/poll";
import { noticeFromError, settleUploadNotice, visibleUploadNotice, type UploadNotice } from "../lib/upload-notice";
import { sortValues } from "../lib/sort";
import { countsFromValues, progressSentence } from "../lib/visual";
import { BTN_PRIMARY, BTN_QUIET, EYEBROW } from "../ui";
import { ErrorMessage } from "./ErrorMessage";
import { ProgressBar, ProgressLegend } from "./ProgressBar";
import { StatusChip } from "./StatusChip";
import { TextPanel } from "./TextPanel";
import { ValueCard } from "./ValueCard";

const TONE: Record<BannerTone, string> = {
  attention: "bg-warn-bg text-warn-ink",
  error: "bg-bad-bg text-bad-ink",
  busy: "bg-info-bg text-info-ink",
  ok: "bg-ok-bg text-ok-ink",
};

const TYPE_NAME = { invoice: "Invoice", lease: "Lease", market_report: "Market report" } as const;

export function DocumentDetail({ id }: { id: string }) {
  const [version, setVersion] = useState<number | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<UserMessage | null>(null);
  const [uploadNotice, setUploadNotice] = useState<UploadNotice | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const { data: d, error, loading, reload } = useResource(
    () => api.getDocument(id, version),
    `${id}:${version ?? "current"}`,
    shouldPollDetail,
  );

  // The blocked-upload message is derived at render time: it is shown only while the current
  // version is queued or extracting. The effect then drops a spent notice for good, so a later
  // retry (failed -> extracting) cannot bring it back. Only a new blocked attempt shows it again.
  const currentStatus = d?.versions.find((v) => v.number === d.currentVersion)?.status ?? null;
  const shownNotice = visibleUploadNotice(uploadNotice, currentStatus);
  useEffect(() => {
    setUploadNotice((n) => settleUploadNotice(n, currentStatus));
  }, [d, currentStatus]);

  const values = useMemo(() => (d ? sortValues(d.values) : []), [d]);
  const counts = useMemo(() => countsFromValues(d?.values ?? []), [d]);
  const selected = d?.values.find((v) => v.id === selectedId) ?? null;

  if (error && !d) {
    return (
      <div className="space-y-3">
        <a href="#/" className="text-sm font-medium text-accent-ink hover:underline">
          ← All documents
        </a>
        <p role="alert" className="rounded-panel bg-bad-bg p-3 text-sm text-bad-ink">
          {error}
        </p>
      </div>
    );
  }
  if (!d) return <p className="text-muted">{loading ? "Loading..." : ""}</p>;

  const readOnly = d.version.number !== d.currentVersion;
  const banner = bannerFor(d);

  const review = async (valueId: string, body: ReviewRequest): Promise<void> => {
    await api.review(valueId, body);
    reload();
  };

  const retry = async (): Promise<void> => {
    setBusy(true);
    setActionError(null);
    try {
      await api.retry(id);
      reload();
    } catch (e) {
      setActionError(describeApiError(e, "retry"));
    } finally {
      setBusy(false);
    }
  };

  const upload = async (file: File): Promise<void> => {
    setUploadNotice(null);
    try {
      await api.uploadVersion(id, file);
      setVersion(undefined); // jump to the new current version
      setSelectedId(null);
      reload();
    } catch (e) {
      const notice = noticeFromError(e); // for example the 409 while the current version is extracting
      setUploadNotice(notice);
      if (notice.blocked) reload(); // refresh the status so the view agrees with the server
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const chooseVersion = (n: number): void => {
    setVersion(n === d.currentVersion ? undefined : n);
    setSelectedId(null);
  };

  return (
    <div className="space-y-6">
      <a href="#/" className="inline-flex items-center gap-1 rounded-full border border-line bg-panel px-3 py-1 text-sm font-medium text-accent-ink hover:border-ink/30">
        ← All documents
      </a>

      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <span className={EYEBROW}>{TYPE_NAME[d.type]}</span>
          <h1 className="mt-3 break-words text-3xl font-semibold tracking-tight sm:text-5xl">{d.title}</h1>
          <p className="mt-1 break-all font-mono text-xs text-muted">{d.id}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StatusChip status={d.version.status} />
          <div role="radiogroup" aria-label="Version" className="inline-flex flex-wrap gap-1 rounded-full border border-line bg-surface p-1">
            {d.versions.map((v) => {
              const on = v.number === d.version.number;
              return (
                <button
                  key={v.number}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => chooseVersion(v.number)}
                  className={`min-h-9 rounded-full px-3 py-1 text-sm font-semibold ${
                    on ? "bg-ink text-white shadow-sm" : "text-muted hover:text-ink"
                  }`}
                >
                  v{v.number}
                  {v.number === d.currentVersion ? <span className="ml-1 text-xs font-medium">current</span> : null}
                  {v.status !== "extracted" ? <span className="ml-1 text-xs font-medium">· {runStatusLabel(v.status)}</span> : null}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {readOnly ? (
        <p className="rounded-panel bg-neutral-bg p-3 text-sm text-neutral-ink">
          Viewing version {d.version.number}, an older version, read-only.{" "}
          <button
            className="rounded font-semibold underline"
            onClick={() => {
              setVersion(undefined);
              setSelectedId(null);
            }}
          >
            Go to the current version (v{d.currentVersion})
          </button>
        </p>
      ) : null}

      <section aria-label="Review summary" className={`rounded-card p-5 sm:p-6 ${TONE[banner.tone]}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0" role={banner.tone === "error" ? "alert" : "status"}>
            <p className="text-2xl font-semibold tracking-tight">{banner.text}</p>
            {banner.message ? <ErrorMessage message={banner.message} className="mt-1 break-words text-sm" /> : null}
          </div>
          {banner.showRetry ? (
            <button disabled={busy} onClick={() => void retry()} className={BTN_PRIMARY}>
              Retry
            </button>
          ) : null}
        </div>
        {counts.total > 0 ? (
          <div className="mt-4 space-y-2">
            <ProgressBar counts={counts} status={d.version.status} />
            <ProgressLegend counts={counts} />
            <span className="sr-only">{progressSentence(counts, d.version.status)}</span>
          </div>
        ) : null}
        {actionError ? <ErrorMessage role="alert" message={actionError} className="mt-2 text-sm" /> : null}
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
          }}
        />
        <button onClick={() => fileRef.current?.click()} className={BTN_QUIET}>
          Upload new version
        </button>
        {shownNotice ? (
          <ErrorMessage
            role="alert"
            message={describeApiError(shownNotice.error ?? shownNotice.message, "upload-version")}
            className="break-words text-sm text-bad-ink"
          />
        ) : null}
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-3">
          {values.length === 0 ? (
            <p className="rounded-card bg-surface p-6 text-center text-sm text-muted">
              {d.version.status === "failed" ? "No values were extracted." : "Values appear here when extraction finishes."}
            </p>
          ) : null}
          {values.map((v) => (
            <ValueCard
              key={v.id}
              value={v}
              readOnly={readOnly}
              selected={v.id === selectedId}
              onSelect={() => setSelectedId(v.id)}
              onReview={review}
            />
          ))}
        </div>
        <div className="lg:sticky lg:top-4">
          <TextPanel text={d.text} selected={selected} />
        </div>
      </div>
    </div>
  );
}
