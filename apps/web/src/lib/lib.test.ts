import { describe, expect, it } from "vitest";
import { bannerFor } from "./banner";
import { detail, doc, value } from "./fixtures";
import { locateEvidence, splitAround } from "./highlight";
import { progressText, runStatusLabel, valueCountText, valueStatusLabel } from "./labels";
import { shouldPollDetail, shouldPollList } from "./poll";
import { carriedText, previousText, showPrevious } from "./previous";
import { needsAttention, sortDocuments, sortValues } from "./sort";

describe("status labels", () => {
  it("labels run statuses", () => {
    expect(["queued", "extracting", "extracted", "failed"].map((s) => runStatusLabel(s as never))).toEqual([
      "Queued", "Extracting", "Extracted", "Failed",
    ]);
  });
  it("labels value statuses and distinguishes gaps", () => {
    expect(valueStatusLabel("pending", false)).toBe("Pending");
    expect(valueStatusLabel("pending", true)).toBe("Gap");
    expect(valueStatusLabel("approved", false)).toBe("Approved");
    expect(valueStatusLabel("approved", true)).toBe("Confirmed missing");
    expect(valueStatusLabel("corrected", false)).toBe("Corrected");
    expect(valueStatusLabel("corrected", true)).toBe("Corrected");
    expect(valueStatusLabel("carried_over", false)).toBe("Carried over");
  });
});

describe("progressText", () => {
  it("renders the four buckets", () => {
    expect(progressText({ pending: 2, approved: 1, corrected: 0, carriedOver: 3, total: 6 }, "extracted")).toBe(
      "2 pending, 1 approved, 0 corrected, 3 carried over",
    );
  });
  it("explains an empty progress by status", () => {
    const none = { pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: 0 };
    expect(progressText(none, "queued")).toBe("Waiting for extraction");
    expect(progressText(none, "extracting")).toBe("Waiting for extraction");
    expect(progressText(none, "failed")).toBe("No values (extraction failed)");
    expect(progressText(none, "extracted")).toBe("No values");
  });
  it("pluralizes the review count", () => {
    expect(valueCountText(1)).toBe("1 value needs review");
    expect(valueCountText(4)).toBe("4 values need review");
  });
});

describe("sortDocuments", () => {
  const ok = doc({ id: "ok", progress: { pending: 0, approved: 3, corrected: 0, carriedOver: 0, total: 3 } });
  const pending = doc({ id: "pending", progress: { pending: 2, approved: 1, corrected: 0, carriedOver: 0, total: 3 } });
  const failed = doc({ id: "failed", status: "failed", progress: { pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: 0 } });
  const busy = doc({ id: "busy", status: "extracting", progress: { pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: 0 } });

  it("puts failed first, then pending review, then in progress, then done", () => {
    expect(sortDocuments([ok, busy, pending, failed]).map((d) => d.id)).toEqual(["failed", "pending", "busy", "ok"]);
  });
  it("is stable within a rank and does not mutate its input", () => {
    const a = doc({ id: "a" });
    const b = doc({ id: "b" });
    const input = [b, a];
    expect(sortDocuments(input).map((d) => d.id)).toEqual(["b", "a"]);
    expect(input.map((d) => d.id)).toEqual(["b", "a"]);
  });
  it("flags attention", () => {
    expect(needsAttention(failed)).toBe(true);
    expect(needsAttention(pending)).toBe(true);
    expect(needsAttention(ok)).toBe(false);
    expect(needsAttention(busy)).toBe(false);
  });
});

describe("sortValues", () => {
  it("orders pending, then gaps, then carried over, then reviewed", () => {
    const reviewedGap = value({ id: "reviewed-gap", value: null, status: "corrected" });
    const approved = value({ id: "approved", status: "approved" });
    const carried = value({ id: "carried", status: "carried_over" });
    const gap = value({ id: "gap", value: null, status: "pending", gapReason: "x" });
    const pending = value({ id: "pending", status: "pending" });
    const pending2 = value({ id: "pending2", status: "pending" });
    const out = sortValues([reviewedGap, approved, carried, gap, pending, pending2]).map((v) => v.id);
    expect(out).toEqual(["pending", "pending2", "gap", "carried", "reviewed-gap", "approved"]);
  });
});

describe("previous and carried text", () => {
  const prev = (over: object) => ({ value: "2025-10-14", version: 1, review: null, ...over });
  it("describes how the previous value was reviewed", () => {
    expect(previousText(prev({ review: { action: "approved", correctedValue: null, note: null, createdAt: "", carriedFrom: null } }))).toBe(
      "Previous: 2025-10-14 (approved, v1)",
    );
    expect(previousText(prev({ value: "5230.29", review: { action: "corrected", correctedValue: "5230.30", note: null, createdAt: "", carriedFrom: null } }))).toBe(
      "Previous: 5230.29 (corrected to 5230.30, v1)",
    );
    expect(previousText(prev({}))).toBe("Previous: 2025-10-14 (not reviewed, v1)");
    expect(previousText(prev({ value: null, version: 2, review: { action: "approved", correctedValue: null, note: null, createdAt: "", carriedFrom: null } }))).toBe(
      "Previous: no value (confirmed missing, v2)",
    );
    expect(previousText(null)).toBeNull();
  });
  it("shows the previous value when it changed or the value is still pending", () => {
    expect(showPrevious(value({ previous: prev({ value: "a" }), value: "b", status: "pending" }))).toBe(true);
    expect(showPrevious(value({ previous: prev({ value: "a" }), value: "b", status: "approved" }))).toBe(true);
    expect(showPrevious(value({ previous: prev({ value: "a" }), value: "a", status: "carried_over" }))).toBe(false);
    expect(showPrevious(value({ previous: prev({ value: "a" }), value: "a", status: "pending" }))).toBe(true);
    expect(showPrevious(value({ previous: null }))).toBe(false);
  });
  it("describes carried-over values", () => {
    const review = { action: "approved" as const, correctedValue: null, note: null, createdAt: "", carriedFrom: 1 };
    expect(carriedText(value({ status: "carried_over", review }))).toBe("Carried over from v1");
    expect(carriedText(value({ status: "approved", review: { ...review, carriedFrom: null } }))).toBeNull();
  });
});

describe("bannerFor", () => {
  it("asks for review when values are pending", () => {
    const d = detail({ values: [value({ status: "pending" }), value({ status: "pending" }), value({ status: "approved" })] });
    expect(bannerFor(d)).toMatchObject({ tone: "attention", text: "2 values need review", showRetry: false });
  });
  it("says everything is reviewed when nothing is pending", () => {
    expect(bannerFor(detail({ values: [value({ status: "approved" })] }))).toMatchObject({ tone: "ok", text: "All values reviewed" });
  });
  it("explains a failure in plain language with a retry button, keeping the raw text as technical details", () => {
    const d = detail({ version: { number: 1, status: "failed", attempt: 5, lastError: "LLM provider returned HTTP 503: busy", canRetry: true } });
    const b = bannerFor(d);
    expect(b).toMatchObject({ tone: "error", text: "Extraction failed", showRetry: true });
    expect(b.message).toMatchObject({
      title: "Extraction couldn't be completed.",
      hint: "You can retry when you're ready.",
      technical: "LLM provider returned HTTP 503: busy",
    });
  });
  it("names a missing key as a configuration problem", () => {
    const d = detail({ version: { number: 1, status: "failed", attempt: 1, lastError: "LLM_API_KEY is not set: extraction is not configured.", canRetry: true } });
    expect(bannerFor(d).message?.title).toBe("Extraction isn't configured on this server yet.");
  });
  it("hides retry for a failed old version", () => {
    const d = detail({ version: { number: 1, status: "failed", attempt: 1, lastError: "x", canRetry: false } });
    expect(bannerFor(d).showRetry).toBe(false);
  });
  it("shows progress, and says a retrying run will retry on its own", () => {
    const d = detail({ version: { number: 1, status: "queued", attempt: 1, lastError: "LLM provider returned HTTP 503: busy", canRetry: false } });
    expect(bannerFor(d)).toMatchObject({ tone: "busy", text: "Waiting to be extracted" });
    expect(bannerFor(d).message).toMatchObject({ title: "The extraction provider is temporarily unavailable.", hint: "We'll retry automatically." });
    const e = detail({ version: { number: 1, status: "extracting", attempt: 2, lastError: null, canRetry: false } });
    expect(bannerFor(e).text).toBe("Extracting (attempt 2)");
    expect(bannerFor(e).message).toBeUndefined();
  });
});

describe("evidence highlighting", () => {
  const text = "Invoice Number: INV-1\nDue Date: 2025-10-14\nDue Date: 2025-10-14";
  it("uses stored offsets when they still match the evidence", () => {
    const r = locateEvidence(text, { evidence: "Due Date: 2025-10-14", evidenceStart: 22, evidenceEnd: 42 });
    expect(r).toEqual({ start: 22, end: 42 });
  });
  it("falls back to a string search when offsets are wrong or missing", () => {
    expect(locateEvidence(text, { evidence: "Due Date: 2025-10-14", evidenceStart: 0, evidenceEnd: 5 })).toEqual({ start: 22, end: 42 });
    expect(locateEvidence(text, { evidence: "INV-1", evidenceStart: null, evidenceEnd: null })).toEqual({ start: 16, end: 21 });
  });
  it("skips quietly when nothing can be found", () => {
    expect(locateEvidence(text, { evidence: "not there", evidenceStart: null, evidenceEnd: null })).toBeNull();
    expect(locateEvidence(text, { evidence: null, evidenceStart: null, evidenceEnd: null })).toBeNull();
    expect(locateEvidence(null, { evidence: "x", evidenceStart: 0, evidenceEnd: 1 })).toBeNull();
  });
  it("splits text around a range", () => {
    expect(splitAround("abcdef", { start: 2, end: 4 })).toEqual({ before: "ab", match: "cd", after: "ef" });
    expect(splitAround("abc", null)).toEqual({ before: "abc", match: "", after: "" });
  });
});

describe("polling", () => {
  it("polls the list only while something is queued or extracting", () => {
    expect(shouldPollList(null)).toBe(false);
    expect(shouldPollList([doc({ status: "extracted" }), doc({ status: "failed" })])).toBe(false);
    expect(shouldPollList([doc({ status: "extracted" }), doc({ status: "queued" })])).toBe(true);
    expect(shouldPollList([doc({ status: "extracting" })])).toBe(true);
  });
  it("polls the detail only while a version is queued or extracting", () => {
    expect(shouldPollDetail(null)).toBe(false);
    expect(shouldPollDetail(detail())).toBe(false);
    const busy = detail({ versions: [{ number: 1, status: "extracted", createdAt: "" }, { number: 2, status: "extracting", createdAt: "" }], currentVersion: 2 });
    expect(shouldPollDetail(busy)).toBe(true);
  });
});
