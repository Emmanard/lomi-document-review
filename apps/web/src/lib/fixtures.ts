import type { DocumentDetail, DocumentListItem, ValueView } from "@lomi/shared";

export const value = (over: Partial<ValueView> = {}): ValueView => ({
  id: "v",
  field: "f",
  fieldType: "string",
  rawValue: "x",
  value: "x",
  evidence: "f: x",
  evidenceStart: 0,
  evidenceEnd: 4,
  gapReason: null,
  status: "pending",
  effectiveValue: "x",
  review: null,
  previous: null,
  ...over,
});

export const doc = (over: Partial<DocumentListItem> = {}): DocumentListItem => ({
  id: "d",
  title: "Doc",
  type: "invoice",
  currentVersion: 1,
  status: "extracted",
  progress: { pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: 3 },
  lastError: null,
  ...over,
});

export const detail = (over: Partial<DocumentDetail> = {}): DocumentDetail => ({
  id: "d",
  type: "invoice",
  title: "Doc",
  currentVersion: 1,
  versions: [{ number: 1, status: "extracted", createdAt: "2026-01-01T00:00:00Z" }],
  version: { number: 1, status: "extracted", attempt: 1, lastError: null, canRetry: false },
  text: "f: x",
  values: [],
  ...over,
});
