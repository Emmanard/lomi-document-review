import { describe, expect, it } from "vitest";
import {
  countOccurrences,
  evidenceUnchanged,
  planCarryOver,
  shouldCarryOver,
  type BaseValue,
  type NewValue,
  type ReviewSnapshot,
} from "./carry-over.js";

// The revised invoice: the issue date appears twice (issue line and the "supersedes" sentence).
const v2Text = [
  "Issue Date: 2025-09-14",
  "Due Date: 2025-11-13",
  "This revised invoice supersedes the version issued on 2025-09-14 and",
  "reflects two additional ergonomic chairs.",
].join("\n");

const approved: ReviewSnapshot = { id: "r-ok", action: "approved", correctedValue: null, note: null };
const corrected: ReviewSnapshot = { id: "r-fix", action: "corrected", correctedValue: "Fixed Name", note: "typo" };

const old = (over: Partial<BaseValue> = {}): BaseValue => ({
  id: "o1", field: "issue_date", value: "2025-09-14", evidence: "Issue Date: 2025-09-14", review: approved, ...over,
});
const next = (over: Partial<NewValue> = {}): NewValue => ({
  field: "issue_date", value: "2025-09-14", evidence: "Issue Date: 2025-09-14", ...over,
});

describe("countOccurrences", () => {
  it("counts overlapping occurrences", () => {
    expect(countOccurrences("aaa", "aa")).toBe(2);
    expect(countOccurrences("abc", "x")).toBe(0);
    expect(countOccurrences("abc", "")).toBe(0);
  });
});

describe("evidenceUnchanged", () => {
  it("accepts an identical quote", () => {
    expect(evidenceUnchanged("Issue Date: 2025-09-14", "Issue Date: 2025-09-14", v2Text)).toBe(true);
  });
  it("accepts a bare old quote against a label-inclusive new quote", () => {
    expect(evidenceUnchanged("2025-09-14", "Issue Date: 2025-09-14", v2Text)).toBe(true);
  });
  it("accepts a label-inclusive old quote against a bare new quote", () => {
    expect(evidenceUnchanged("Issue Date: 2025-09-14", "2025-09-14", v2Text)).toBe(true);
  });
  it("accepts the duplicate-occurrence case: the bare date occurs twice but quotes agree", () => {
    expect(countOccurrences(v2Text, "2025-09-14")).toBe(2);
    expect(evidenceUnchanged("2025-09-14", "2025-09-14", v2Text)).toBe(true);
  });
  it("ignores whitespace differences", () => {
    expect(evidenceUnchanged("Issue   Date:\n2025-09-14", "Issue Date: 2025-09-14", v2Text)).toBe(true);
  });
  it("rejects when the old quote no longer occurs in the new text", () => {
    expect(evidenceUnchanged("Due Date: 2025-10-14", "Due Date: 2025-10-14", v2Text)).toBe(false);
  });
  it("accepts unrelated quotes only when the old quote occurs exactly once", () => {
    const t = "Alpha: 5 and Beta: 5";
    // old and new quotes differ and are not contained in each other
    expect(evidenceUnchanged("Alpha: 5", "Beta: 5", t)).toBe(true);
    expect(evidenceUnchanged("5", "Alpha: 5 and", "5 then 5")).toBe(true); // contained
    expect(evidenceUnchanged("x 5", "y 5", "x 5 x 5 y 5")).toBe(false); // old occurs twice, quotes disagree
  });
  it("rejects missing evidence", () => {
    expect(evidenceUnchanged(null, "a", "a")).toBe(false);
    expect(evidenceUnchanged("a", null, "a")).toBe(false);
    expect(evidenceUnchanged("  ", "a", "a")).toBe(false);
  });
});

describe("shouldCarryOver", () => {
  it("carries when value and evidence are unchanged and the old value was reviewed", () => {
    expect(shouldCarryOver(old(), next(), v2Text)).toBe(true);
  });
  it("does not carry when the value changed", () => {
    const b = old({ field: "due_date", value: "2025-10-14", evidence: "Due Date: 2025-10-14" });
    expect(shouldCarryOver(b, next({ field: "due_date", value: "2025-11-13", evidence: "Due Date: 2025-11-13" }), v2Text)).toBe(false);
  });
  it("does not carry when the value is equal but the old quote is gone", () => {
    expect(shouldCarryOver(old({ evidence: "Date of issue: 2025-09-14" }), next(), v2Text)).toBe(false);
  });
  it("does not carry when the old value had no review", () => {
    expect(shouldCarryOver(old({ review: null }), next(), v2Text)).toBe(false);
  });
  it("never carries a gap, old or new", () => {
    expect(shouldCarryOver(old({ value: null, evidence: null }), next(), v2Text)).toBe(false);
    expect(shouldCarryOver(old(), next({ value: null, evidence: null }), v2Text)).toBe(false);
  });
  it("compares original extracted values, not the reviewer's correction", () => {
    const b = old({ review: { ...corrected, correctedValue: "2025-09-15" } });
    expect(shouldCarryOver(b, next(), v2Text)).toBe(true);
    // a new extraction equal to the CORRECTED value (but not the original) must not carry
    expect(shouldCarryOver(b, next({ value: "2025-09-15" }), v2Text)).toBe(false);
  });
});

describe("planCarryOver", () => {
  it("sets previous for every field with a base, carries only the unchanged reviewed ones", () => {
    const base: BaseValue[] = [
      old({ id: "a", field: "issue_date" }),
      old({ id: "b", field: "due_date", value: "2025-10-14", evidence: "Due Date: 2025-10-14", review: corrected }),
      old({ id: "c", field: "vendor_name", value: null, evidence: null, review: corrected }),
      old({ id: "d", field: "invoice_number", value: "N-1", evidence: "N-1", review: null }),
    ];
    const plan = planCarryOver(
      base,
      [
        next({ field: "issue_date" }),
        next({ field: "due_date", value: "2025-11-13", evidence: "Due Date: 2025-11-13" }),
        next({ field: "vendor_name", value: "Meridian", evidence: "Meridian" }),
        next({ field: "invoice_number", value: "N-1", evidence: "N-1" }),
        next({ field: "total_amount", value: "1.00", evidence: "Total Due: 1.00" }),
      ],
      v2Text + "\nMeridian\nN-1",
    );
    const by = Object.fromEntries(plan.map((d) => [d.field, d]));
    expect(by["issue_date"]).toEqual({ field: "issue_date", previousValueId: "a", carryReview: approved });
    expect(by["due_date"]?.previousValueId).toBe("b");
    expect(by["due_date"]?.carryReview).toBeNull(); // value changed
    expect(by["vendor_name"]?.previousValueId).toBe("c");
    expect(by["vendor_name"]?.carryReview).toBeNull(); // old value was a gap
    expect(by["invoice_number"]?.previousValueId).toBe("d");
    expect(by["invoice_number"]?.carryReview).toBeNull(); // nothing to carry
    expect(by["total_amount"]).toEqual({ field: "total_amount", previousValueId: null, carryReview: null });
  });

  it("preserves a corrected review exactly (action, corrected value and note)", () => {
    const base = [old({ field: "vendor_name", value: "Meridian", evidence: "Meridian", review: corrected })];
    const [d] = planCarryOver(base, [next({ field: "vendor_name", value: "Meridian", evidence: "Meridian" })], "Meridian Inc");
    expect(d?.carryReview).toEqual(corrected);
  });

  it("gives a new gap a previous pointer but never carries", () => {
    const [d] = planCarryOver([old()], [next({ value: null, evidence: null })], v2Text);
    expect(d).toEqual({ field: "issue_date", previousValueId: "o1", carryReview: null });
  });

  it("returns no previous pointers when there is no base", () => {
    const plan = planCarryOver([], [next()], v2Text);
    expect(plan).toEqual([{ field: "issue_date", previousValueId: null, carryReview: null }]);
  });
});
