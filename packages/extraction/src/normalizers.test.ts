import { describe, expect, it } from "vitest";
import {
  normalize,
  normalizeDate,
  normalizeMoney,
  normalizeNumber,
  normalizePercent,
  normalizeString,
} from "./normalizers.js";

describe("normalizeString", () => {
  it("trims and collapses whitespace", () => {
    expect(normalizeString("  Meridian \n Office   Supplies LLC ")).toBe("Meridian Office Supplies LLC");
  });
  it("rejects empty input", () => {
    expect(normalizeString("  \n")).toBeNull();
  });
});

describe("normalizeDate", () => {
  it.each([
    ["2025-09-14", "2025-09-14"],
    ["March 1, 2025", "2025-03-01"],
    ["March 01, 2025", "2025-03-01"],
    ["December 31 2025", "2025-12-31"],
    ["1 March 2025", "2025-03-01"],
    ["14 September 2025", "2025-09-14"],
    ["Sep 14, 2025", "2025-09-14"],
    ["sept. 4, 2025", "2025-09-04"],
    ["1st March 2025", "2025-03-01"],
    ["2024-02-29", "2024-02-29"],
    ["March  1,\n2025", "2025-03-01"],
  ])("accepts %s", (raw, want) => {
    expect(normalizeDate(raw)).toBe(want);
  });
  it.each(["2025-13-01", "2025-02-29", "2025-04-31", "March 32, 2025", "Marchh 1, 2025", "14/09/2025", "2025-9-14", "tomorrow", ""])(
    "rejects %s",
    (raw) => {
      expect(normalizeDate(raw)).toBeNull();
    },
  );
});

describe("normalizeMoney", () => {
  it.each([
    ["$5,230.29", "5230.29"],
    ["5230.29", "5230.29"],
    ["$2,350.00", "2350.00"],
    ["$1,985", "1985.00"],
    ["1985.5", "1985.50"],
    ["USD 1,000", "1000.00"],
    ["€ 12.5", "12.50"],
    ["$1,234,567.89", "1234567.89"],
    ["$0.99", "0.99"],
    ["$007.10", "7.10"],
    ["75.00 USD", "75.00"],
  ])("accepts %s", (raw, want) => {
    expect(normalizeMoney(raw)).toBe(want);
  });
  it.each(["$12.345", "12,34", "$1,23,456", "twelve", "$-5.00", "5.", "", "$"])("rejects %s", (raw) => {
    expect(normalizeMoney(raw)).toBeNull();
  });
  it("never goes through floating point", () => {
    expect(normalizeMoney("$9007199254740993.10")).toBe("9007199254740993.10");
  });
});

describe("normalizeNumber", () => {
  it.each([
    ["24", "24"],
    ["24 months", "24"],
    ["1,200", "1200"],
    ["007", "7"],
    ["0", "0"],
  ])("accepts %s", (raw, want) => {
    expect(normalizeNumber(raw)).toBe(want);
  });
  it.each(["twenty-four", "2.5", "-3", "(24)", "", "24-36"])("rejects %s", (raw) => {
    expect(normalizeNumber(raw)).toBeNull();
  });
});

describe("normalizePercent", () => {
  it.each([
    ["4.2%", "4.2"],
    ["4.2 %", "4.2"],
    ["4.2", "4.2"],
    ["3.80%", "3.80"],
    ["-1.5%", "-1.5"],
    ["05%", "5"],
    ["100%", "100"],
  ])("accepts %s", (raw, want) => {
    expect(normalizePercent(raw)).toBe(want);
  });
  it.each(["%", "four percent", "4,2%", "4.2.1%", ""])("rejects %s", (raw) => {
    expect(normalizePercent(raw)).toBeNull();
  });
});

describe("normalize dispatch", () => {
  it("routes by field type", () => {
    expect(normalize("string", " a  b ")).toBe("a b");
    expect(normalize("date", "March 1, 2025")).toBe("2025-03-01");
    expect(normalize("money", "$1,985")).toBe("1985.00");
    expect(normalize("number", "24")).toBe("24");
    expect(normalize("percent", "4.2%")).toBe("4.2");
  });
});
