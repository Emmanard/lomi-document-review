import type { FieldType } from "@lomi/shared";
import { collapseWhitespace } from "./text.js";

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5,
  june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9,
  october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};

const pad = (n: number, width: number): string => String(n).padStart(width, "0");

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isoDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || year < 1) return null;
  if (day > daysInMonth(year, month)) return null;
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/** Accepts YYYY-MM-DD, "Month D, YYYY" and "D Month YYYY" (full or 3-letter month names). */
export function normalizeDate(raw: string): string | null {
  const s = collapseWhitespace(raw);
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(s);
  if (m) {
    const month = MONTHS[(m[1] ?? "").toLowerCase()];
    return month ? isoDate(Number(m[3]), month, Number(m[2])) : null;
  }
  m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\.?,?\s+(\d{4})$/.exec(s);
  if (m) {
    const month = MONTHS[(m[2] ?? "").toLowerCase()];
    return month ? isoDate(Number(m[3]), month, Number(m[1])) : null;
  }
  return null;
}

const stripLeadingZeros = (digits: string): string => digits.replace(/^0+(?=\d)/, "");

/** Strips currency marks and thousands separators; exactly two decimals; string handling only. */
export function normalizeMoney(raw: string): string | null {
  let s = collapseWhitespace(raw).replace(/^(?:USD|US\$|\$|€|£)\s*/i, "").replace(/\s*USD$/i, "");
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(s)) return null;
  s = s.replace(/,/g, "");
  const [intPart = "", frac = ""] = s.split(".");
  if (frac.length > 2) return null;
  return `${stripLeadingZeros(intPart)}.${frac.padEnd(2, "0")}`;
}

/** Digits only; thousands separators and a trailing unit word (for example "months") are tolerated. */
export function normalizeNumber(raw: string): string | null {
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\s*[A-Za-z][A-Za-z .]*)?$/.exec(collapseWhitespace(raw));
  if (!m?.[1]) return null;
  return stripLeadingZeros(m[1].replace(/,/g, ""));
}

/** Strips the percent sign: "4.2%" -> "4.2". */
export function normalizePercent(raw: string): string | null {
  const m = /^(-?)(\d+)(\.\d+)?\s*%?$/.exec(collapseWhitespace(raw));
  if (!m) return null;
  return `${m[1] ?? ""}${stripLeadingZeros(m[2] ?? "")}${m[3] ?? ""}`;
}

export function normalizeString(raw: string): string | null {
  const s = collapseWhitespace(raw);
  return s.length > 0 ? s : null;
}

/** Deterministic normalization by field type. Null means the raw value is not valid for the type. */
export function normalize(type: FieldType, raw: string): string | null {
  switch (type) {
    case "string":
      return normalizeString(raw);
    case "date":
      return normalizeDate(raw);
    case "money":
      return normalizeMoney(raw);
    case "number":
      return normalizeNumber(raw);
    case "percent":
      return normalizePercent(raw);
  }
}
