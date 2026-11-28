import { useEffect, useMemo, useRef } from "react";
import type { ValueView } from "@lomi/shared";
import { locateEvidence, splitAround } from "../lib/highlight";

export function TextPanel({ text, selected }: { text: string | null; selected: ValueView | null }) {
  const markRef = useRef<HTMLElement>(null);
  const range = useMemo(() => (selected ? locateEvidence(text, selected) : null), [text, selected]);
  const parts = useMemo(() => splitAround(text ?? "", range), [text, range]);

  // Scroll the quote into view when a card is selected; skip quietly when it cannot be located.
  useEffect(() => {
    markRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [range?.start, range?.end, selected?.id]);

  return (
    <section className="rounded-lg border border-slate-200 bg-white">
      <h2 className="border-b border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700">Document text (this version)</h2>
      {text === null ? (
        <p className="p-4 text-sm text-slate-500">The text appears once extraction has run.</p>
      ) : (
        <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed text-slate-800">
          {parts.before}
          {parts.match ? (
            <mark ref={markRef} className="rounded bg-yellow-200 px-0.5">{parts.match}</mark>
          ) : null}
          {parts.after}
        </pre>
      )}
      {selected && selected.evidence && !range ? (
        <p className="border-t border-slate-200 px-4 py-2 text-xs text-slate-500">The quote for {selected.field} could not be located in the text.</p>
      ) : null}
    </section>
  );
}
