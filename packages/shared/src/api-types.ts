import type { DocumentType, ReviewAction, RunStatus, ValueStatus } from "./enums.js";

export interface ApiError {
  error: string;
  message: string;
}

export interface UploadResponse {
  documentId: string;
  versionId: string;
  versionNumber: number;
  status: "queued";
}

export interface ProgressCounts {
  pending: number;
  approved: number;
  corrected: number;
  carriedOver: number;
  total: number;
}

export interface DocumentListItem {
  id: string;
  title: string;
  type: DocumentType;
  currentVersion: number;
  status: RunStatus;
  progress: ProgressCounts;
  lastError: string | null;
}

export interface ReviewView {
  action: ReviewAction;
  correctedValue: string | null;
  note: string | null;
  createdAt: string;
  /** Version number the review was carried over from, if any. */
  carriedFrom: number | null;
}

export interface PreviousView {
  value: string | null;
  version: number;
  review: ReviewView | null;
}

export interface ValueView {
  id: string;
  field: string;
  fieldType: string;
  rawValue: string | null;
  value: string | null;
  evidence: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  gapReason: string | null;
  status: ValueStatus;
  effectiveValue: string | null;
  review: ReviewView | null;
  previous: PreviousView | null;
}

export interface DocumentDetail {
  id: string;
  type: DocumentType;
  title: string;
  currentVersion: number;
  versions: { number: number; status: RunStatus; createdAt: string }[];
  version: {
    number: number;
    status: RunStatus;
    attempt: number;
    lastError: string | null;
    canRetry: boolean;
  };
  text: string | null;
  values: ValueView[];
}

/** Body of POST /values/:id/review. */
export interface ReviewRequest {
  action: "approve" | "correct";
  /** Required (non-empty) for "correct". */
  value?: string;
  note?: string;
}

/** Response of POST /documents/:id/retry. */
export interface RetryResponse {
  documentId: string;
  versionId: string;
  versionNumber: number;
  /** "queued" when a failed run was requeued; "extracted" when it was already done (no-op). */
  status: "queued" | "extracted";
}
