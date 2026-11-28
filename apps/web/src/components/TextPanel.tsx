import { useEffect, useMemo, useRef } from "react";
import type { ValueView } from "@lomi/shared";
import { locateEvidence, splitAround } from "../lib/highlight";
import { prefersReducedMotion } from "../lib/motion";
import { EYEBROW } from "../ui";

export function TextPanel({ text, selected }: { text: string | null; selected: ValueView | null }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const markRef = useRef<HTMLElement>(null);
  const range = useMemo(() => (selected ? locateEvidence(text, selected) : null), [text, selected]);
  const parts = useMemo(() => splitAround(text ?? "", range), [text, range]);

  // Bring the quote into view inside the panel (not the whole page); skip quietly when it cannot be located.
  useEffect(() => {
    const box = boxRef.current;
    const mark = markRef.current;
    if (!box || !mark) return;
    const top = mark.offsetTop - box.clientHeight / 2 + mark.offsetHeight / 2;
    box.scrollTo({ top: Math.max(0, top), behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, [range?.start, range?.end, selected?.id]);

  return (
    <section id="document-text" aria-labelledby="document-text-heading" className="rounded-card border border-line bg-surface p-5">
      <span className={EYEBROW}>Source</span>
      <h2 id="document-text-heading" className="mt-3 text-lg font-semibold tracking-tight">
        Document text <span className="text-sm font-normal text-muted">(this version)</span>
      </h2>
      {text === null ? (
        <p className="mt-3 rounded-panel bg-panel p-4 text-sm text-muted">The text appears once extraction has run.</p>
      ) : (
        <div ref={boxRef} className="relative mt-3 max-h-[60vh] overflow-auto rounded-panel bg-panel p-4">
          <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">
            {parts.before}
            {parts.match ? (
              <mark ref={markRef} className="rounded bg-mark px-0.5 text-ink">
                {parts.match}
              </mark>
            ) : null}
            {parts.after}
          </pre>
        </div>
      )}
      {selected && selected.evidence && !range ? (
        <p className="mt-3 text-xs text-muted">The quote for {humanName(selected.field)} could not be located in the text.</p>
      ) : null}
    </section>
  );
}

const humanName = (field: string): string => field.replace(/_/g, " ");
