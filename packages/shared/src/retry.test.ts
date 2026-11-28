import { describe, expect, it } from "vitest";
import { backoffSeconds, retryUntil } from "./retry.js";

describe("backoffSeconds", () => {
  it("follows 5s then 20s", () => {
    expect(backoffSeconds(1)).toBe(5);
    expect(backoffSeconds(2)).toBe(20);
    expect(backoffSeconds(3)).toBe(60);
    expect(backoffSeconds(4)).toBe(60);
  });
});

describe("retryUntil", () => {
  it("retries until success", async () => {
    let n = 0;
    const out = await retryUntil(async () => {
      if (++n < 3) throw new Error("no");
      return "ok";
    }, { attempts: 5, delayMs: 1 });
    expect(out).toBe("ok");
    expect(n).toBe(3);
  });
  it("throws the last error when exhausted", async () => {
    await expect(retryUntil(async () => { throw new Error("boom"); }, { attempts: 2, delayMs: 1 })).rejects.toThrow("boom");
  });
});
