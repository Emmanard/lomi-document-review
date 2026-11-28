import { describe, expect, it } from "vitest";
import { value } from "./fixtures";
import { countsFromValues, humanField, progressSegments, progressSentence, splitQuote } from "./visual";

const counts = (pending: number, approved: number, corrected: number, carriedOver: number) => ({
  pending, approved, corrected, carriedOver, total: pending + approved + corrected + carriedOver,
});

describe("progressSegments", () => {
  it("hides zero-count segments and keeps reading order", () => {
    expect(progressSegments(counts(2, 0, 0, 3)).map((s) => [s.key, s.count])).toEqual([["pending", 2], ["carriedOver", 3]]);
    expect(progressSegments(counts(0, 0, 0, 0))).toEqual([]);
  });
});

describe("progressSentence", () => {
  it("speaks only about non-zero counts", () => {
    expect(progressSentence(counts(2, 0, 0, 3), "extracted")).toBe("2 to review, 3 carried over");
    expect(progressSentence(counts(1, 1, 1, 1), "extracted")).toBe("1 to review, 1 approved, 1 corrected, 1 carried over");
  });
  it("says a finished document is fully reviewed", () => {
    expect(progressSentence(counts(0, 3, 1, 2), "extracted")).toBe("All reviewed, 3 approved, 1 corrected, 2 carried over");
  });
  it("describes extraction state separately when there are no values", () => {
    expect(progressSentence(counts(0, 0, 0, 0), "queued")).toBe("Waiting for extraction");
    expect(progressSentence(counts(0, 0, 0, 0), "extracting")).toBe("Waiting for extraction");
    expect(progressSentence(counts(0, 0, 0, 0), "failed")).toBe("No values: extraction failed");
    expect(progressSentence(counts(0, 0, 0, 0), "extracted")).toBe("No values");
  });
});

describe("countsFromValues", () => {
  it("buckets values by status and matches the API's arithmetic", () => {
    const c = countsFromValues([
      value({ status: "pending" }), value({ status: "pending", value: null }), value({ status: "approved" }),
      value({ status: "corrected" }), value({ status: "carried_over" }),
    ]);
    expect(c).toEqual({ pending: 2, approved: 1, corrected: 1, carriedOver: 1, total: 5 });
    expect(c.pending + c.approved + c.corrected + c.carriedOver).toBe(c.total);
  });
});

describe("splitQuote", () => {
  it("marks the raw value inside the quote", () => {
    expect(splitQuote("Due Date: 2025-10-14", "2025-10-14")).toEqual({ before: "Due Date: ", match: "2025-10-14", after: "" });
    expect(splitQuote("Total Due: $5,230.29 USD", "$5,230.29")).toEqual({ before: "Total Due: ", match: "$5,230.29", after: " USD" });
  });
  it("leaves the quote whole when the value is missing or absent", () => {
    expect(splitQuote("Due Date: x", null)).toEqual({ before: "Due Date: x", match: "", after: "" });
    expect(splitQuote("Due Date: x", "zzz")).toEqual({ before: "Due Date: x", match: "", after: "" });
    expect(splitQuote("Due Date: x", "  ")).toEqual({ before: "Due Date: x", match: "", after: "" });
  });
});

describe("humanField", () => {
  it("turns snake case into a label", () => {
    expect(humanField("due_date")).toBe("Due date");
    expect(humanField("average_rent_1br")).toBe("Average rent 1br");
  });
});
