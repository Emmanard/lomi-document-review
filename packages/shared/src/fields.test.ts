import { describe, expect, it } from "vitest";
import { loadFieldConfig } from "./fields.js";

describe("loadFieldConfig", () => {
  it("loads the fixture field list for every type", () => {
    const c = loadFieldConfig();
    expect(c.invoice.map((f) => f.field)).toContain("total_amount");
    expect(c.market_report.find((f) => f.field === "vacancy_rate")?.type).toBe("percent");
    expect(c.lease).toHaveLength(5);
  });
});
