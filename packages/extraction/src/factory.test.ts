import { describe, expect, it } from "vitest";
import { ConfigurationError, MISSING_API_KEY_MESSAGE } from "./errors.js";
import { createProvider } from "./factory.js";

const base = { baseUrl: "https://llm.example/v1", model: "m", apiKey: "k", timeoutMs: 1000 };

describe("createProvider", () => {
  it("fails with the stable configuration message when the API key is missing", () => {
    expect(() => createProvider({ ...base, apiKey: "  " })).toThrow(ConfigurationError);
    expect(() => createProvider({ ...base, apiKey: "" })).toThrow(MISSING_API_KEY_MESSAGE);
  });
  it("fails when the model or base url is not usable", () => {
    expect(() => createProvider({ ...base, model: "" })).toThrow(/LLM_MODEL is not set/);
    expect(() => createProvider({ ...base, baseUrl: "ftp://x" })).toThrow(/LLM_BASE_URL/);
  });
  it("reuses one provider per settings so a learned response mode persists", () => {
    expect(createProvider(base)).toBe(createProvider({ ...base }));
    expect(createProvider(base)).not.toBe(createProvider({ ...base, model: "other" }));
  });
});
