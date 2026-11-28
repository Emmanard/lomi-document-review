import { useState } from "react";
import type { ReviewRequest, ValueView } from "@lomi/shared";
import { errorText } from "../api";
import { valueStatusLabel } from "../lib/labels";
import { carriedText, previousText, showPrevious } from "../lib/previous";
import { isGap } from "../lib/sort";

const BADGE: Record<string, string> = {
  Pending: "bg-amber-100 text-amber-900",
  Gap: "bg-orange-100 text-orange-900",
  Approved: "bg-emerald-100 text-emerald-800",
  "Confirmed missing": "bg-slate-200 text-slate-700",
  Corrected: "bg-violet-100 text-violet-800",
  "Carried over": "bg-sky-100 text-sky-800",
};

export interface ValueCardProps {
  value: ValueView;
  readOnly: boolean;
  selected: boolean;
  onSelect: () => void;
  onReview: (valueId: string, body: ReviewRequest) => Promise<void>;
}

export function ValueCard({ value: v, readOnly, selected, onSelect, onReview }: ValueCardProps) {
  const gap = isGap(v);
  const label = valueStatusLabel(v.status, gap);
  const [correcting, setCorrecting] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (body: ReviewRequest): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await onReview(v.id, body);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async (): Promise<void> => {
    if (!draft.trim()) {
      setError("A value is required to correct.");
      return;
    }
    const ok = await send({ action: "correct", value: draft.trim(), ...(note.trim() ? { note: note.trim() } : {}) });
    if (ok) {
      setCorrecting(false);
      setDraft("");
      setNote("");
    }
  };

  const prev = showPrevious(v) ? previousText(v.previous) : null;
  const carried = carriedText(v);
  const extractedShown = v.status === "corrected" && v.value !== null && v.effectiveValue !== v.value;
  const unresolvedGap = gap && v.status === "pending";
  const border = selected ? "border-slate-900 ring-1 ring-slate-900" : "border-slate-200";

  return (
    <article
      onClick={onSelect}
      className={`cursor-pointer rounded-lg border bg-white p-4 ${border} ${v.status === "pending" ? "border-l-4 border-l-amber-400" : ""}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-mono text-sm font-semibold text-slate-800">{v.field}</h3>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${BADGE[label] ?? ""}`}>{label}</span>
      </header>

      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        <div>
          {unresolvedGap ? (
            <div className="rounded border border-orange-300 bg-orange-50 p-3">
              <p className="text-sm font-semibold text-orange-900">Not found in the document</p>
              <p className="mt-1 text-sm text-orange-900">{v.gapReason}</p>
            </div>
          ) : (
            <>
              <p className="text-lg font-semibold break-words">
                {v.effectiveValue ?? <span className="text-slate-500">No value</span>}
              </p>
              {extractedShown ? <p className="text-xs text-slate-500">Extracted value: {v.value}</p> : null}
              {gap && v.status !== "pending" && v.gapReason ? <p className="text-xs text-slate-500">Gap reason: {v.gapReason}</p> : null}
            </>
          )}
          {prev ? <p className="mt-1 text-sm font-medium text-amber-800">{prev}</p> : null}
          {carried ? <p className="mt-1 text-sm text-sky-800">{carried}</p> : null}
          {v.review?.note ? <p className="mt-1 text-sm text-slate-600">Note: {v.review.note}</p> : null}
        </div>

        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Source quote</p>
          {v.evidence ? (
            <blockquote className="mt-1 whitespace-pre-wrap break-words border-l-2 border-slate-300 pl-3 text-sm text-slate-700">{v.evidence}</blockquote>
          ) : (
            <p className="mt-1 text-sm text-slate-500">{gap ? "No source quote (not found in the text)" : "No source quote"}</p>
          )}
        </div>
      </div>

      {!readOnly ? (
        <div className="mt-3" onClick={(e) => e.stopPropagation()}>
          {correcting ? (
            <div className="space-y-2 rounded bg-slate-50 p-3">
              <label className="block text-sm">
                <span className="mb-1 block font-medium">Correct value (required)</span>
                <input value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus className="w-full rounded border border-slate-300 px-2 py-1.5" />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-slate-600">Note (optional)</span>
                <input value={note} onChange={(e) => setNote(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1.5" />
              </label>
              <div className="flex gap-2">
                <button disabled={busy} onClick={() => void save()} className="rounded bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
                  Save correction
                </button>
                <button disabled={busy} onClick={() => { setCorrecting(false); setError(null); }} className="rounded border border-slate-300 px-3 py-1.5 text-sm">
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                disabled={busy || v.status === "approved"}
                onClick={() => void send({ action: "approve" })}
                className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
              >
                {gap ? "Confirm missing" : "Approve"}
              </button>
              <button
                disabled={busy}
                onClick={() => { setCorrecting(true); setDraft(v.effectiveValue ?? ""); }}
                className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold hover:bg-slate-100"
              >
                {gap ? "Enter value" : "Correct"}
              </button>
            </div>
          )}
          {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : null}
        </div>
      ) : null}
    </article>
  );
}
