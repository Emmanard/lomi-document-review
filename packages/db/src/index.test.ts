import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@lomi/db", () => {
  it("exposes its package name", () => {
    expect(packageName).toBe("@lomi/db");
  });
});
