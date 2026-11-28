import { useMemo, useRef, useState } from "react";
import type { ReviewRequest } from "@lomi/shared";
import { api, errorText } from "../api";
import { useResource } from "../hooks";
import { bannerFor, type BannerTone } from "../lib/banner";
import { runStatusLabel } from "../lib/labels";
import { shouldPollDetail } from "../lib/poll";
import { sortValues } from "../lib/sort";
import { StatusChip } from "./StatusChip";
import { TextPanel } from "./TextPanel";
import { ValueCard } from "./ValueCard";

const TONE: Record<BannerTone, string> = {
  attention: "border-amber-300 bg-amber-50 text-amber-900",
  error: "border-red-300 bg-red-50 text-red-900",
  busy: "border-blue-300 bg-blue-50 text-blue-900",
  ok: "border-emerald-300 bg-emerald-50 text-emerald-900",
};

export function DocumentDetail({ id }: { id: string }) {
  const [version, setVersion] = useState<number | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const { data: d, error, loading, reload } = useResource(
    () => api.getDocument(id, version),
    `${id}:${version ?? "current"}`,
    shouldPollDetail,
  );

  const values = useMemo(() => (d ? sortValues(d.values) : []), [d]);
  const selected = d?.values.find((v) => v.id === selectedId) ?? null;

  if (error && !d) {
    return (
      <div className="space-y-3">
        <a href="#/" className="text-sm text-slate-600 underline">All documents</a>
        <p role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>
      </div>
    );
  }
  if (!d) return <p className="text-slate-500">{loading ? "Loading..." : ""}</p>;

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
      setActionError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const upload = async (file: File): Promise<void> => {
    setUploadError(null);
    try {
      await api.uploadVersion(id, file);
      setVersion(undefined); // jump to the new current version
      setSelectedId(null);
      reload();
    } catch (e) {
      setUploadError(errorText(e)); // for example the 409 while the current version is extracting
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div className="space-y-4">
      <a href="#/" className="text-sm text-slate-600 underline">All documents</a>

      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-bold">{d.title}</h1>
          <p className="text-sm text-slate-500">{d.type.replace("_", " ")} · {d.id}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StatusChip status={d.version.status} />
          <label className="text-sm">
            <span className="sr-only">Version</span>
            <select
              value={d.version.number}
              onChange={(e) => {
                const n = Number(e.target.value);
                setVersion(n === d.currentVersion ? undefined : n);
                setSelectedId(null);
              }}
              className="rounded border border-slate-300 bg-white px-2 py-1.5"
            >
              {[...d.versions].reverse().map((v) => (
                <option key={v.number} value={v.number}>
                  v{v.number}{v.number === d.currentVersion ? " (current)" : ""} · {runStatusLabel(v.status)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>

      {readOnly ? (
        <p className="rounded border border-slate-300 bg-slate-100 p-3 text-sm text-slate-700">
          You are viewing version {d.version.number}, an older version. It is read-only.{" "}
          <button className="font-semibold underline" onClick={() => { setVersion(undefined); setSelectedId(null); }}>
            Go to the current version (v{d.currentVersion})
          </button>
        </p>
      ) : null}

      <div className={`rounded-lg border p-4 ${TONE[banner.tone]}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-lg font-bold">{banner.text}</p>
            {banner.detail ? <p className="mt-1 text-sm">{banner.detail}</p> : null}
          </div>
          {banner.showRetry ? (
            <button disabled={busy} onClick={() => void retry()} className="rounded bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">
              Retry
            </button>
          ) : null}
        </div>
        {actionError ? <p role="alert" className="mt-2 text-sm font-medium">{actionError}</p> : null}
      </div>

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
        <button onClick={() => fileRef.current?.click()} className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold hover:bg-slate-100">
          Upload new version
        </button>
        {uploadError ? <p role="alert" className="text-sm font-medium text-red-700">{uploadError}</p> : null}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-3">
          {values.length === 0 ? (
            <p className="rounded border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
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
