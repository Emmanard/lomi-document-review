import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@lomi/extraction", () => {
  it("exposes its package name", () => {
    expect(packageName).toBe("@lomi/extraction");
  });
});
