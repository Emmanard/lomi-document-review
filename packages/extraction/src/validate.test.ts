import { describe, expect, it } from "vitest";
import type { FieldSpec } from "@lomi/shared";
import type { RawFieldResult } from "./provider.js";
import {
  GAP_EVIDENCE,
  GAP_NOT_FOUND_DEFAULT,
  GAP_NOT_RETURNED,
  GAP_RAW_VALUE,
  GAP_UNVERIFIED,
  buildValues,
  validateField,
} from "./validate.js";

const text = "Due Date: 2025-10-14\nTotal Due: $5,230.29\nTerm: twenty-four (24)\nmonths, starting March 1, 2025";
const due: FieldSpec = { field: "due_date", type: "date" };

const result = (over: Partial<RawFieldResult>): RawFieldResult => ({
  field: "due_date",
  raw_value: "2025-10-14",
  normalized_value: "2025-10-14",
  evidence: "Due Date: 2025-10-14",
  not_found_reason: null,
  ...over,
});

describe("validateField", () => {
  it("keeps a fully valid value with offsets and verbatim evidence", () => {
    const v = validateField(due, result({}), text);
    expect(v).toMatchObject({ value: "2025-10-14", rawValue: "2025-10-14", gapReason: null, evidenceStart: 0, evidenceEnd: 20 });
    expect(text.slice(v.evidenceStart ?? -1, v.evidenceEnd ?? -1)).toBe(v.evidence);
  });

  it("stores the normalized value computed locally, not the model's formatting", () => {
    const v = validateField({ field: "lease_start", type: "date" }, {
      field: "lease_start", raw_value: "March 1, 2025", normalized_value: "2025-03-01",
      evidence: "starting March 1, 2025", not_found_reason: null,
    }, text);
    expect(v.value).toBe("2025-03-01");
    expect(v.rawValue).toBe("March 1, 2025");
  });

  it("stores evidence with the document's own whitespace when the quote differs only in whitespace", () => {
    const v = validateField({ field: "term_months", type: "number" }, {
      field: "term_months", raw_value: "24", normalized_value: "24",
      evidence: "twenty-four (24) months", not_found_reason: null,
    }, text);
    expect(v.value).toBe("24");
    expect(v.evidence).toBe("twenty-four (24)\nmonths");
  });

  it("check 1: model-reported not found becomes a gap with its reason", () => {
    const v = validateField(due, result({ raw_value: null, normalized_value: null, evidence: null, not_found_reason: "Not in the text" }), text);
    expect(v).toMatchObject({ value: null, gapReason: "Not in the text", evidence: null, evidenceStart: null });
  });

  it("check 1: falls back to a default reason, and treats partial answers as not found", () => {
    expect(validateField(due, result({ raw_value: null, normalized_value: null, evidence: null }), text).gapReason).toBe(GAP_NOT_FOUND_DEFAULT);
    expect(validateField(due, result({ evidence: null }), text).gapReason).toBe(GAP_NOT_FOUND_DEFAULT);
    expect(validateField(due, result({ normalized_value: "  " }), text).gapReason).toBe(GAP_NOT_FOUND_DEFAULT);
  });

  it("check 2: fabricated evidence becomes a gap and nothing else is kept", () => {
    const v = validateField(due, result({ evidence: "Due Date: 2025-12-31", raw_value: "2025-12-31", normalized_value: "2025-12-31" }), text);
    expect(v).toMatchObject({ value: null, rawValue: null, evidence: null, gapReason: GAP_EVIDENCE });
  });

  it("check 2: case-changed evidence is rejected", () => {
    expect(validateField(due, result({ evidence: "due date: 2025-10-14" }), text).gapReason).toBe(GAP_EVIDENCE);
  });

  it("check 3: raw value outside the evidence is rejected", () => {
    const v = validateField(due, result({ raw_value: "2025-11-13", normalized_value: "2025-11-13" }), text);
    expect(v.gapReason).toBe(GAP_RAW_VALUE);
  });

  it("check 4: a normalized value that does not match the raw value is rejected", () => {
    const v = validateField(due, result({ normalized_value: "2025-10-15" }), text);
    expect(v.gapReason).toBe(GAP_UNVERIFIED);
  });

  it("check 4: a raw value the normalizer cannot parse is rejected", () => {
    const v = validateField({ field: "x", type: "money" }, {
      field: "x", raw_value: "twenty-four", normalized_value: "24.00",
      evidence: "Term: twenty-four (24)", not_found_reason: null,
    }, text);
    expect(v.gapReason).toBe(GAP_UNVERIFIED);
  });

  it("runs the checks in order (evidence is checked before the raw value)", () => {
    const v = validateField(due, result({ evidence: "Nope", raw_value: "zzz", normalized_value: "zzz" }), text);
    expect(v.gapReason).toBe(GAP_EVIDENCE);
  });

  it("a missing model entry is a gap", () => {
    expect(validateField(due, undefined, text).gapReason).toBe(GAP_NOT_RETURNED);
  });

  it("the money total is accepted when the evidence carries the label", () => {
    const v = validateField({ field: "total_amount", type: "money" }, {
      field: "total_amount", raw_value: "$5,230.29", normalized_value: "5230.29",
      evidence: "Total Due: $5,230.29", not_found_reason: null,
    }, text);
    expect(v.value).toBe("5230.29");
  });
});

describe("buildValues", () => {
  const fields: FieldSpec[] = [
    { field: "due_date", type: "date" },
    { field: "total_amount", type: "money" },
    { field: "missing", type: "string" },
  ];
  it("returns one row per expected field in order; drops unknown, keeps the first duplicate, gaps the missing", () => {
    const out = buildValues(fields, [
      result({}),
      result({ evidence: "Due Date: 2025-12-31" }),
      { field: "surprise", raw_value: "x", normalized_value: "x", evidence: "x", not_found_reason: null },
    ], text);
    expect(out.values.map((v) => v.field)).toEqual(["due_date", "total_amount", "missing"]);
    expect(out.values[0]?.value).toBe("2025-10-14");
    expect(out.values[1]?.gapReason).toBe(GAP_NOT_RETURNED);
    expect(out.unknownFields).toEqual(["surprise"]);
    expect(out.duplicateFields).toEqual(["due_date"]);
  });
  it("satisfies the table invariant: value is null exactly when a gap reason is set", () => {
    const out = buildValues(fields, [result({}), result({ field: "total_amount", evidence: "bogus" })], text);
    for (const v of out.values) expect(v.value === null).toBe(v.gapReason !== null);
  });
});
