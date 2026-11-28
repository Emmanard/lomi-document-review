/** Shared class strings so buttons, inputs and labels look the same everywhere. */
export const BTN =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-full px-5 py-2 text-sm font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-50";
export const BTN_PRIMARY = `${BTN} bg-accent-ink text-white shadow-sm hover:bg-[#1f5fb3] active:scale-[0.98]`;
export const BTN_QUIET = `${BTN} border border-line bg-panel text-ink hover:border-ink/30 hover:bg-white active:scale-[0.98]`;
export const INPUT =
  "block w-full rounded-2xl border border-line bg-panel px-4 py-2.5 text-sm text-ink placeholder:text-muted transition-colors hover:border-ink/30";
/** Dashed mono tag, echoing the /submit label on the Lomi Labs site. */
export const EYEBROW =
  "inline-flex items-center rounded-full border border-dashed border-ink/30 px-3 py-0.5 font-mono text-xs text-muted";
export const LABEL = "mb-1.5 block text-sm font-medium text-muted";
