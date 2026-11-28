import type { DocumentDetail, DocumentListItem } from "@lomi/shared";
import { isActive } from "./labels";

export const POLL_INTERVAL_MS = 2000;

export const shouldPollList = (docs: DocumentListItem[] | null): boolean =>
  !!docs && docs.some((d) => isActive(d.status));

/** Poll while any version of the document is queued or extracting. */
export const shouldPollDetail = (d: DocumentDetail | null): boolean =>
  !!d && (d.versions.some((v) => isActive(v.status)) || isActive(d.version.status));
