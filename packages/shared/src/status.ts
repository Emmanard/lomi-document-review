import type { ReviewAction, ValueStatus } from "./enums.js";

export interface LatestReview {
  action: ReviewAction;
  correctedValue: string | null;
  carriedFromReviewId: string | null;
}

/** Derived status of a value from its latest review (never stored). */
export function deriveValueStatus(latest: LatestReview | null): ValueStatus {
  if (!latest) return "pending";
  if (latest.carriedFromReviewId) return "carried_over";
  return latest.action === "approved" ? "approved" : "corrected";
}

/** The value a reviewer effectively stands behind: the correction if any, else the extracted value. */
export function effectiveValue(extracted: string | null, latest: LatestReview | null): string | null {
  if (latest?.action === "corrected") return latest.correctedValue;
  return extracted;
}
