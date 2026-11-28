import { useState } from "react";
import type { ReviewRequest, ValueView } from "@lomi/shared";
import { valueStatusLabel } from "../lib/labels";
import { describeApiError, type UserMessage } from "../lib/messages";
import { prefersReducedMotion } from "../lib/motion";
import { carriedText, previousText, showPrevious } from "../lib/previous";
import { isGap } from "../lib/sort";
import { humanField, splitQuote } from "../lib/visual";
import { BTN_PRIMARY, BTN_QUIET, INPUT, LABEL } from "../ui";
import { ErrorMessage } from "./ErrorMessage";

const PILL: Record<string, string> = {
  Pending: "bg-warn-bg text-warn-ink",
  Gap: "bg-warn-bg text-warn-ink",
  Approved: "bg-ok-bg text-ok-ink",
  "Carried over": "bg-ok-bg text-ok-ink",
  Corrected: "bg-info-bg text-info-ink",
  "Confirmed missing": "bg-neutral-bg text-neutral-ink",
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
  const [error, setError] = useState<UserMessage | null>(null);

  const send = async (body: ReviewRequest): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await onReview(v.id, body);
      return true;
    } catch (e) {
      setError(describeApiError(e, "review"));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async (): Promise<void> => {
    if (!draft.trim()) {
      setError({ title: "A value is required to correct." });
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
  const quote = v.evidence ? splitQuote(v.evidence, v.rawValue) : null;

  const jumpToText = (): void => {
    document.getElementById("document-text")?.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  };

  return (
    <article
      onClick={onSelect}
      className={`cursor-pointer rounded-card border bg-surface p-4 transition-all hover:shadow-lift sm:p-5 ${
        selected ? "border-accent ring-2 ring-accent/40" : unresolvedGap || v.status === "pending" ? "border-seg-pending/60" : "border-transparent"
      }`}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          title={v.field}
          aria-pressed={selected}
          onClick={(e) => {
            e.stopPropagation();
            onSelect();
          }}
          className="rounded text-left font-mono text-xs font-medium uppercase tracking-wider text-muted hover:text-ink"
        >
          {humanField(v.field)}
        </button>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${PILL[label] ?? ""}`}>{label}</span>
      </header>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="min-w-0 rounded-panel bg-panel p-4 shadow-sm">
          {unresolvedGap ? (
            <div className="rounded-panel bg-warn-bg p-3 text-warn-ink">
              <p className="text-sm font-semibold">Not found in the document</p>
              <p className="mt-1 break-words text-sm">{v.gapReason}</p>
            </div>
          ) : (
            <>
              <p className="break-words text-2xl font-semibold tracking-tight text-ink">
                {v.effectiveValue ?? <span className="text-muted">No value</span>}
              </p>
              {extractedShown ? <p className="mt-1 text-xs text-muted">Extracted value: {v.value}</p> : null}
              {gap && v.status !== "pending" && v.gapReason ? (
                <p className="mt-1 break-words text-xs text-muted">Gap reason: {v.gapReason}</p>
              ) : null}
            </>
          )}
          {prev ? <p className="mt-2 text-sm font-medium text-muted">{prev}</p> : null}
          {carried ? <p className="mt-2 text-sm font-medium text-ok-ink">{carried}</p> : null}
          {v.review?.note ? <p className="mt-2 break-words text-sm text-muted">Note: {v.review.note}</p> : null}
        </div>

        <div className="min-w-0 rounded-panel bg-panel p-4 shadow-sm">
          <p className="font-mono text-xs uppercase tracking-wider text-muted">Source quote</p>
          {quote ? (
            <blockquote className="mt-2 whitespace-pre-wrap break-words border-l-2 border-accent/50 pl-3 text-sm leading-relaxed">
              {quote.before}
              {quote.match ? <mark className="rounded bg-mark px-0.5 text-ink">{quote.match}</mark> : null}
              {quote.after}
            </blockquote>
          ) : (
            <p className="mt-2 text-sm text-muted">{gap ? "No source quote (not found in the text)" : "No source quote"}</p>
          )}
          {selected && v.evidence ? (
            <p className="mt-3 flex flex-wrap items-center gap-x-3 text-xs font-medium text-accent-ink">
              Highlighted in the document text
              <button type="button" onClick={(e) => { e.stopPropagation(); jumpToText(); }} className="rounded underline lg:hidden">
                Jump to text
              </button>
            </p>
          ) : null}
        </div>
      </div>

      {!readOnly ? (
        <div className="mt-3" onClick={(e) => e.stopPropagation()}>
          {correcting ? (
            <div className="space-y-3 rounded-panel bg-panel p-4">
              <div>
                <label htmlFor={`correct-${v.id}`} className={LABEL}>
                  Correct value (required)
                </label>
                <input id={`correct-${v.id}`} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus className={INPUT} />
              </div>
              <div>
                <label htmlFor={`note-${v.id}`} className={LABEL}>
                  Note (optional)
                </label>
                <input id={`note-${v.id}`} value={note} onChange={(e) => setNote(e.target.value)} className={INPUT} />
              </div>
              <div className="flex flex-wrap gap-2">
                <button disabled={busy} onClick={() => void save()} className={BTN_PRIMARY}>
                  Save correction
                </button>
                <button disabled={busy} onClick={() => { setCorrecting(false); setError(null); }} className={BTN_QUIET}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button disabled={busy || v.status === "approved"} onClick={() => void send({ action: "approve" })} className={BTN_PRIMARY}>
                {gap ? "Confirm missing" : "Approve"}
              </button>
              <button disabled={busy} onClick={() => { setCorrecting(true); setDraft(v.effectiveValue ?? ""); }} className={BTN_QUIET}>
                {gap ? "Enter value" : "Correct"}
              </button>
            </div>
          )}
          {error ? <ErrorMessage role="alert" message={error} className="mt-2 break-words text-sm text-bad-ink" /> : null}
        </div>
      ) : null}
    </article>
  );
}
