import { describe, expect, it } from "vitest";
import type { RunStatus } from "@lomi/shared";
import { ApiRequestError } from "../api";
import { noticeFromError, settleUploadNotice, visibleUploadNotice, type UploadNotice } from "./upload-notice";

const BLOCKED: UploadNotice = {
  message: "The current version is still being extracted; wait for it to finish before uploading another.",
  blocked: true,
};

/** Replays what the page does on every render and every data refresh. */
function replay(start: UploadNotice | null, statuses: RunStatus[]): { shown: (string | null)[]; final: UploadNotice | null } {
  let state = start;
  const shown: (string | null)[] = [];
  for (const s of statuses) {
    shown.push(visibleUploadNotice(state, s)?.message ?? null); // render
    state = settleUploadNotice(state, s); // effect after the render
  }
  return { shown, final: state };
}

describe("noticeFromError", () => {
  it("marks a 409 as blocked and keeps the API's wording", () => {
    const n = noticeFromError(new ApiRequestError(409, "EXTRACTION_IN_PROGRESS", BLOCKED.message));
    expect(n).toMatchObject(BLOCKED);
  });
  it("does not mark other failures as blocked", () => {
    expect(noticeFromError(new ApiRequestError(415, "INVALID_FILE", "File content is not a PDF")).blocked).toBe(false);
    expect(noticeFromError(new ApiRequestError(413, "FILE_TOO_LARGE", "too big")).blocked).toBe(false);
    expect(noticeFromError(new Error("boom"))).toMatchObject({ message: "boom", blocked: false });
  });
});

describe("blocked-upload message transitions", () => {
  it("1. extracting -> failed: the message disappears (never shown beside the failure)", () => {
    const { shown, final } = replay(BLOCKED, ["extracting", "failed"]);
    expect(shown).toEqual([BLOCKED.message, null]);
    expect(final).toBeNull();
  });

  it("2. failed -> extracting after Retry: the message does not come back", () => {
    const { shown } = replay(BLOCKED, ["extracting", "failed", "extracting", "extracting"]);
    expect(shown).toEqual([BLOCKED.message, null, null, null]);
  });

  it("3. extracting -> extracted: the message stays cleared", () => {
    const { shown, final } = replay(BLOCKED, ["extracting", "extracted", "extracted"]);
    expect(shown).toEqual([BLOCKED.message, null, null]);
    expect(final).toBeNull();
  });

  it("4. a new blocked attempt while extracting shows the message again", () => {
    const first = replay(BLOCKED, ["extracting", "failed", "extracting"]);
    expect(first.shown[2]).toBeNull();
    // the reviewer clicks Upload again while the retried run is extracting
    const second = replay(noticeFromError(new ApiRequestError(409, "EXTRACTION_IN_PROGRESS", BLOCKED.message)), ["extracting"]);
    expect(second.shown).toEqual([BLOCKED.message]);
  });

  it("also covers a queued current version", () => {
    expect(replay(BLOCKED, ["queued"]).shown).toEqual([BLOCKED.message]);
  });

  it("hides it at once if the view still thought the version was done (stale view), and drops it for good", () => {
    const { shown, final } = replay(BLOCKED, ["extracted", "extracting"]);
    expect(shown).toEqual([null, null]);
    expect(final).toBeNull();
  });

  it("never shows a blocked notice before the status is known", () => {
    expect(visibleUploadNotice(BLOCKED, null)).toBeNull();
    expect(settleUploadNotice(BLOCKED, null)).toBeNull();
  });
});

describe("other upload errors are not tied to extraction status", () => {
  const bad: UploadNotice = { message: "File content is not a PDF", blocked: false };
  it("stay visible whatever the status, until the next attempt", () => {
    const { shown, final } = replay(bad, ["extracting", "failed", "extracted"]);
    expect(shown).toEqual([bad.message, bad.message, bad.message]);
    expect(final).toEqual(bad);
  });
  it("no notice means nothing shown", () => {
    expect(visibleUploadNotice(null, "extracting")).toBeNull();
    expect(settleUploadNotice(null, "failed")).toBeNull();
  });
});
