import type { DocumentDetail } from "@lomi/shared";
import { isActive, valueCountText } from "./labels";
import { describeRunError, type UserMessage } from "./messages";

export type BannerTone = "attention" | "error" | "busy" | "ok";

export interface Banner {
  tone: BannerTone;
  text: string;
  /** Plain-language explanation under the headline (what happened, what to do); raw text is in `technical`. */
  message?: UserMessage;
  showRetry: boolean;
}

/** The one-line answer to "what do I need to do here?". */
export function bannerFor(d: DocumentDetail): Banner {
  const { status, lastError, canRetry, attempt } = d.version;
  const pending = d.values.filter((v) => v.status === "pending").length;

  if (status === "failed") {
    return { tone: "error", text: "Extraction failed", message: describeRunError(lastError, status) ?? undefined, showRetry: canRetry };
  }
  if (isActive(status)) {
    const text = status === "queued" ? "Waiting to be extracted" : `Extracting (attempt ${attempt})`;
    return {
      tone: "busy",
      text,
      message: describeRunError(lastError, status) ?? undefined,
      showRetry: false,
    };
  }
  if (pending > 0) return { tone: "attention", text: valueCountText(pending), showRetry: false };
  return { tone: "ok", text: "All values reviewed", showRetry: false };
}
