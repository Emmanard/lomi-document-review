import { describe, expect, it } from "vitest";
import { findEvidence, rawValueInEvidence } from "./evidence.js";
import { collapseWhitespace, collapseWithMap } from "./text.js";

const text = "Invoice Number: INV-1\nIssue Date:   2025-09-14\n\nDue Date: 2025-10-14\nTotal Due: $5,230.29";

describe("collapseWithMap", () => {
  it("collapses runs to one space and maps each kept character to its original index", () => {
    const c = collapseWithMap("a  b\n\nc");
    expect(c.text).toBe("a b c");
    // a=0, space=1 (first of the run), b=3, space=4, c=6
    expect(c.map).toEqual([0, 1, 3, 4, 6]);
  });
  it("collapseWhitespace trims and preserves case and punctuation", () => {
    expect(collapseWhitespace("  Foo,\t Bar.\n")).toBe("Foo, Bar.");
  });
});

describe("findEvidence", () => {
  it("finds an exact quote and returns offsets into the original text", () => {
    const m = findEvidence(text, "Due Date: 2025-10-14");
    expect(m).not.toBeNull();
    expect(text.slice(m?.start, m?.end)).toBe("Due Date: 2025-10-14");
    expect(m?.verbatim).toBe("Due Date: 2025-10-14");
  });

  it("matches across differing whitespace and maps offsets to the original spacing", () => {
    // The quote uses single spaces; the document has three spaces and a blank line.
    const m = findEvidence(text, "Issue Date: 2025-09-14 Due Date: 2025-10-14");
    expect(m).not.toBeNull();
    expect(m?.verbatim).toBe("Issue Date:   2025-09-14\n\nDue Date: 2025-10-14");
    expect(text.slice(m?.start, m?.end)).toBe(m?.verbatim);
  });

  it("matches a quote that itself has odd whitespace", () => {
    const m = findEvidence(text, "  Invoice   Number:\nINV-1 ");
    expect(m?.verbatim).toBe("Invoice Number: INV-1");
    expect(m?.start).toBe(0);
  });

  it("rejects fabricated evidence", () => {
    expect(findEvidence(text, "Due Date: 2025-12-31")).toBeNull();
    expect(findEvidence(text, "Purchase Order: 77")).toBeNull();
  });

  it("is case sensitive", () => {
    expect(findEvidence(text, "due date: 2025-10-14")).toBeNull();
    expect(findEvidence(text, "DUE DATE: 2025-10-14")).toBeNull();
  });

  it("is punctuation sensitive", () => {
    expect(findEvidence(text, "Due Date 2025-10-14")).toBeNull();
    expect(findEvidence(text, "Total Due: 5,230.29")).toBeNull();
  });

  it("rejects empty or whitespace-only evidence", () => {
    expect(findEvidence(text, "")).toBeNull();
    expect(findEvidence(text, "  \n ")).toBeNull();
  });

  it("uses the first occurrence when the quote repeats", () => {
    const t = "x Date: 2025-09-14 y\nsupersedes Date: 2025-09-14 z";
    const m = findEvidence(t, "Date: 2025-09-14");
    expect(m?.start).toBe(2);
  });

  it("gives offsets that stay correct after leading whitespace in the text", () => {
    const t = "\n\n   Hello   World";
    const m = findEvidence(t, "Hello World");
    expect(t.slice(m?.start, m?.end)).toBe("Hello   World");
  });
});

describe("rawValueInEvidence", () => {
  it("accepts a raw value inside its evidence", () => {
    expect(rawValueInEvidence("Due Date: 2025-10-14", "2025-10-14")).toBe(true);
  });
  it("collapses whitespace on both sides", () => {
    expect(rawValueInEvidence("twenty-four (24)\nmonths", "24 months")).toBe(false);
    expect(rawValueInEvidence("twenty-four (24)\nmonths", "(24) months")).toBe(true);
  });
  it("rejects a raw value that is not in the evidence", () => {
    expect(rawValueInEvidence("Due Date: 2025-10-14", "2025-11-13")).toBe(false);
  });
  it("rejects an empty raw value and is case sensitive", () => {
    expect(rawValueInEvidence("Due Date: 2025-10-14", " ")).toBe(false);
    expect(rawValueInEvidence("Invoice Number: INV-1", "inv-1")).toBe(false);
  });
});
