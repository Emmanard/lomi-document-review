import { describe, expect, it } from "vitest";
import { SYSTEM_PROMPT, buildUserPrompt, renderPrompt, responseJsonSchema } from "./prompt.js";
import type { ExtractionRequest } from "./provider.js";

const req: ExtractionRequest = {
  documentType: "lease",
  fields: [{ field: "monthly_rent", type: "money" }, { field: "lease_start", type: "date" }],
  text: "Rent: $1.00",
};

describe("system prompt", () => {
  it("asks for the shortest single line or fragment containing label and value", () => {
    expect(SYSTEM_PROMPT).toContain("SHORTEST single line or sentence fragment");
    expect(SYSTEM_PROMPT).toContain("contains both the field's label and its value");
  });
  it("forbids quoting whole clauses or paragraphs", () => {
    expect(SYSTEM_PROMPT).toContain("Never quote a whole clause, sentence group or paragraph");
  });
  it("keeps the verbatim and substring rules unchanged", () => {
    expect(SYSTEM_PROMPT).toContain("CHARACTER FOR CHARACTER");
    expect(SYSTEM_PROMPT).toContain("MUST be a substring of evidence");
    expect(SYSTEM_PROMPT).toContain("Include the label");
  });
  it("keeps the not-found, no-guessing and output-shape rules", () => {
    expect(SYSTEM_PROMPT).toContain("Never guess, infer, calculate");
    expect(SYSTEM_PROMPT).toContain("set raw_value, normalized_value and evidence to null");
    expect(SYSTEM_PROMPT).toContain('{"fields": [ ... ]}');
  });
  it("documents every normalized format", () => {
    for (const f of ["string:", "date: YYYY-MM-DD", "money:", "number:", "percent:"]) expect(SYSTEM_PROMPT).toContain(f);
  });
  it("contains no fixture values", () => {
    for (const v of ["INV-2025", "5230.29", "Dana Okafor", "Eastport", "Meridian"]) expect(SYSTEM_PROMPT).not.toContain(v);
  });
});

describe("user prompt and schema", () => {
  it("lists field names and types and wraps the text", () => {
    const u = buildUserPrompt(req);
    expect(u).toContain("- monthly_rent (money)");
    expect(u).toContain("- lease_start (date)");
    expect(u).toContain("<document>\nRent: $1.00\n</document>");
  });
  it("renders both messages for storage", () => {
    const r = renderPrompt(req);
    expect(r.startsWith("[system]")).toBe(true);
    expect(r).toContain("[user]");
  });
  it("restricts the schema's field to the requested names", () => {
    const schema = responseJsonSchema(req) as { properties: { fields: { items: { properties: { field: { enum: string[] } } } } } };
    expect(schema.properties.fields.items.properties.field.enum).toEqual(["monthly_rent", "lease_start"]);
  });
});
