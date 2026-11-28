/** Shared class strings so buttons, inputs and labels look the same everywhere. */
export const BTN =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50";
export const BTN_PRIMARY = `${BTN} bg-ink text-white hover:bg-black`;
export const BTN_QUIET = `${BTN} border border-line bg-panel text-ink hover:bg-neutral-bg`;
export const INPUT =
  "block w-full rounded-panel border border-line bg-panel px-3 py-2 text-sm text-ink placeholder:text-muted";
export const EYEBROW =
  "inline-flex items-center rounded-full bg-neutral-bg px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wider text-neutral-ink";
export const LABEL = "mb-1 block text-sm font-medium text-muted";
