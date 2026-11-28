import type { RunStatus } from "@lomi/shared";
import { ApiRequestError } from "../api";
import { isActive } from "./labels";

/** The message from the last failed "Upload new version" attempt. */
export interface UploadNotice {
  message: string;
  /** True when the API refused because the current version is still queued or extracting (409). */
  blocked: boolean;
  /** The original error, so the page can explain it in plain language. */
  error?: unknown;
}

export function noticeFromError(err: unknown): UploadNotice {
  const message = err instanceof Error ? err.message : String(err);
  const blocked = err instanceof ApiRequestError && (err.code === "EXTRACTION_IN_PROGRESS" || err.status === 409);
  return { message, blocked, error: err };
}

/**
 * What to show, derived at render time. A blocked-upload message is true only while
 * the current version is queued or extracting, so it can never sit next to
 * "Extraction failed" or an extracted document, even for one render.
 */
export function visibleUploadNotice(notice: UploadNotice | null, status: RunStatus | null): UploadNotice | null {
  if (!notice) return null;
  if (notice.blocked && !(status && isActive(status))) return null;
  return notice;
}

/**
 * What to remember. Once the current version has left queued/extracting, a blocked
 * notice is spent and is dropped for good, so a later retry (failed -> extracting)
 * cannot make it reappear. Only a new blocked attempt shows it again.
 */
export function settleUploadNotice(notice: UploadNotice | null, status: RunStatus | null): UploadNotice | null {
  return visibleUploadNotice(notice, status) === null ? null : notice;
}
