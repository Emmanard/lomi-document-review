import type { RunStatus } from "@lomi/shared";
import { ApiRequestError } from "../api";
import { isActive } from "./labels";

/**
 * A plain-language message: what happened and what to do next. The raw text (a stored
 * error, an API message) is kept apart as `technical` and only shown inside a native
 * "Technical details" disclosure, never as the main message.
 */
export interface UserMessage {
  title: string;
  hint?: string;
  technical?: string;
}

export const GENERIC_TITLE = "Something went wrong.";
export const GENERIC_HINT = "Try again.";

// ---- stored run errors (extraction_runs.last_error) ----------------------------------------

export type RunErrorKind =
  | "not-configured"
  | "provider-rejected"
  | "refused"
  | "unreadable-pdf"
  | "temporary"
  | "interrupted"
  | "unknown";

/** Classifies the text the worker stores in last_error. */
export function classifyRunError(raw: string): RunErrorKind {
  if (/LLM_API_KEY is not set|LLM_MODEL is not set|LLM_BASE_URL must be|extraction is not configured/i.test(raw)) {
    return "not-configured";
  }
  if (/PDF could not be parsed|PDF contains no extractable text/i.test(raw)) return "unreadable-pdf";
  if (/declined to process this document|content filter blocked/i.test(raw)) return "refused";
  if (/lease expired/i.test(raw)) return "interrupted";
  if (/rejected the credentials/i.test(raw)) return "provider-rejected";
  const http = /HTTP (\d{3})/i.exec(raw);
  if (http) {
    const code = Number(http[1]);
    if (code === 408 || code === 429 || code >= 500) return "temporary";
    if (code >= 400) return "provider-rejected";
  }
  if (
    /timed out|LLM request failed|non-JSON body|no message content|truncated|did not match the expected schema|not valid JSON|reported an error/i.test(
      raw,
    )
  ) {
    return "temporary";
  }
  return "unknown";
}

/**
 * Message for an extraction run's stored error, given the run status. While attempts remain
 * (queued or extracting) the message says it will retry; once failed it says what to do.
 * Returns null when there is no error to explain.
 */
export function describeRunError(raw: string | null, status: RunStatus): UserMessage | null {
  if (!raw) return null;
  const kind = classifyRunError(raw);
  const retrying = isActive(status);

  switch (kind) {
    case "not-configured":
      return {
        title: "Extraction isn't configured on this server yet.",
        hint: "Ask whoever runs this server to set the model provider key and model, then press Retry.",
        technical: raw,
      };
    case "provider-rejected":
      return {
        title: "Extraction isn't set up correctly on this server.",
        hint: "The model provider refused the request. Ask whoever runs this server to check the provider key, model and URL, then press Retry.",
        technical: raw,
      };
    case "refused":
      return {
        title: "The model declined to process this document.",
        hint: "Retrying is unlikely to help. Try a different model or document.",
        technical: raw,
      };
    case "unreadable-pdf":
      return {
        title: "We couldn't read this PDF.",
        hint: "Check that it is a text-based PDF (not a scan) and upload it again.",
        technical: raw,
      };
    case "interrupted":
      return retrying
        ? { title: "The extraction was interrupted.", hint: "We'll retry automatically.", technical: raw }
        : { title: "Extraction couldn't be completed.", hint: "You can retry when you're ready.", technical: raw };
    case "temporary":
      return retrying
        ? {
            title: "The extraction provider is temporarily unavailable.",
            hint: "We'll retry automatically.",
            technical: raw,
          }
        : { title: "Extraction couldn't be completed.", hint: "You can retry when you're ready.", technical: raw };
    case "unknown":
      return retrying
        ? { title: "The last attempt didn't complete.", hint: "We'll retry automatically.", technical: raw }
        : { title: GENERIC_TITLE, hint: GENERIC_HINT, technical: raw };
  }
}

// ---- API errors -------------------------------------------------------------------------------

export type ApiContext = "upload-document" | "upload-version" | "review" | "retry";

/** "The limit is 10 MB." from the API's own message ("File exceeds the 10 MB limit"); no number, no claim. */
function limitSentence(apiMessage: string): string | null {
  const m = /(\d+(?:\.\d+)?)\s*MB/i.exec(apiMessage);
  return m ? `The limit is ${m[1]} MB.` : null;
}

/** Message for a failed API call. Anything unrecognised becomes the generic message. */
export function describeApiError(err: unknown, context: ApiContext): UserMessage {
  if (!(err instanceof ApiRequestError)) {
    return { title: GENERIC_TITLE, hint: GENERIC_HINT, technical: err instanceof Error ? err.message : String(err) };
  }
  const technical = err.message;
  const { code, status } = err;

  if (status === 0 || code === "NETWORK") {
    return { title: "We couldn't reach the server.", hint: "Check your connection and try again.", technical };
  }
  if (code === "INVALID_FILE" || status === 415) {
    return { title: "This file isn't a PDF.", hint: "Choose a PDF file (.pdf) and try again.", technical };
  }
  if (code === "FILE_TOO_LARGE" || status === 413) {
    const limit = limitSentence(err.message);
    return { title: "This file is too large.", hint: [limit, "Choose a smaller PDF."].filter(Boolean).join(" "), technical };
  }
  if (code === "EXTRACTION_IN_PROGRESS") {
    return {
      title: "The current version is still being extracted.",
      hint: "Wait for it to finish, then upload the new version.",
      technical,
    };
  }
  if (code === "VERSION_NOT_CURRENT") {
    return {
      title: "This value belongs to an older version, so it can't be changed.",
      hint: "Open the current version to review it. Reload the page if you don't see it.",
      technical,
    };
  }
  if (code === "RETRY_NOT_ALLOWED") {
    return {
      title: "This extraction can't be retried right now.",
      hint: "It may already be running or finished. Reload the page to see where it stands.",
      technical,
    };
  }
  if (code === "NOT_FOUND" || status === 404) {
    return { title: "We couldn't find that.", hint: "It may have been removed. Go back to the document list and try again.", technical };
  }
  if (code === "VALIDATION_ERROR" || status === 400) {
    return context === "review"
      ? { title: "That change couldn't be saved.", hint: "Check the value and try again.", technical }
      : { title: "The upload wasn't accepted.", hint: "Choose a PDF file and a document type, then try again.", technical };
  }
  if (status >= 500 || code === "INTERNAL") {
    return { title: "The server ran into a problem.", hint: "Try again in a moment.", technical };
  }
  return { title: GENERIC_TITLE, hint: GENERIC_HINT, technical };
}

/** One line for places that cannot hold a disclosure (for example a link card). */
export function shortRunMessage(raw: string | null, status: RunStatus): string | null {
  return describeRunError(raw, status)?.title ?? null;
}
