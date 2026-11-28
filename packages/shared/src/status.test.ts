import { describe, expect, it } from "vitest";
import { deriveValueStatus, effectiveValue } from "./status.js";

describe("deriveValueStatus", () => {
  it("is pending without a review", () => {
    expect(deriveValueStatus(null)).toBe("pending");
  });
  it("maps fresh reviews", () => {
    expect(deriveValueStatus({ action: "approved", correctedValue: null, carriedFromReviewId: null })).toBe("approved");
    expect(deriveValueStatus({ action: "corrected", correctedValue: "x", carriedFromReviewId: null })).toBe("corrected");
  });
  it("carried reviews win over their action", () => {
    expect(deriveValueStatus({ action: "approved", correctedValue: null, carriedFromReviewId: "r1" })).toBe("carried_over");
  });
});

describe("effectiveValue", () => {
  it("uses the correction when corrected", () => {
    expect(effectiveValue("a", { action: "corrected", correctedValue: "b", carriedFromReviewId: null })).toBe("b");
  });
  it("uses the extracted value otherwise", () => {
    expect(effectiveValue("a", { action: "approved", correctedValue: null, carriedFromReviewId: null })).toBe("a");
    expect(effectiveValue(null, null)).toBeNull();
  });
});
