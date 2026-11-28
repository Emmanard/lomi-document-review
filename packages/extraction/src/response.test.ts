import { describe, expect, it } from "vitest";
import { TransientError } from "./errors.js";
import { parseModelOutput } from "./response.js";

const good = {
  fields: [{ field: "a", raw_value: "1", normalized_value: "1", evidence: "a: 1", not_found_reason: null }],
};

describe("parseModelOutput", () => {
  it("parses a valid object", () => {
    expect(parseModelOutput(JSON.stringify(good))).toEqual(good.fields);
  });
  it("accepts omitted null keys", () => {
    const out = parseModelOutput(JSON.stringify({ fields: [{ field: "a", not_found_reason: "absent" }] }));
    expect(out[0]).toEqual({ field: "a", raw_value: null, normalized_value: null, evidence: null, not_found_reason: "absent" });
  });
  it("strips a markdown fence", () => {
    expect(parseModelOutput("```json\n" + JSON.stringify(good) + "\n```")).toEqual(good.fields);
  });
  it("throws a transient error for invalid JSON and keeps the details", () => {
    try {
      parseModelOutput("not json", { prompt: "p", rawResponse: "r" });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(TransientError);
      expect((e as TransientError).details).toEqual({ prompt: "p", rawResponse: "r" });
    }
  });
  it("throws a transient error when the schema does not match", () => {
    expect(() => parseModelOutput(JSON.stringify({ fields: [{ field: 3 }] }))).toThrow(TransientError);
    expect(() => parseModelOutput(JSON.stringify({ items: [] }))).toThrow(/schema/);
    expect(() => parseModelOutput(JSON.stringify({ fields: [{ field: "a", raw_value: 5 }] }))).toThrow(TransientError);
  });
});
