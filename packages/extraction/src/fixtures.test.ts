import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { fixturesDir, loadFieldConfig, type DocumentType } from "@lomi/shared";
import { PermanentError } from "./errors.js";
import { parsePdfText } from "./parse-pdf.js";
import type { RawFieldResult } from "./provider.js";
import { buildValues } from "./validate.js";

const read = (name: string): Uint8Array => new Uint8Array(readFileSync(join(fixturesDir(), "documents", name)));
const files = {
  invoice: "invoice-001.pdf",
  invoiceV2: "invoice-001.v2.pdf",
  lease: "lease-excerpt-001.pdf",
  report: "market-report-excerpt-001.pdf",
} as const;

const texts = {} as Record<keyof typeof files, string>;
beforeAll(async () => {
  for (const [k, f] of Object.entries(files)) texts[k as keyof typeof files] = await parsePdfText(read(f));
});

describe("parsePdfText on the fixtures", () => {
  it("is deterministic across repeated parses", async () => {
    for (const f of Object.values(files)) {
      const a = await parsePdfText(read(f));
      const b = await parsePdfText(read(f));
      expect(b).toBe(a);
    }
  });
  it("normalizes line endings and leaves the input buffer usable", async () => {
    const bytes = read(files.invoice);
    const before = bytes.length;
    const t = await parsePdfText(bytes);
    expect(t).not.toContain("\r");
    expect(bytes.length).toBe(before);
  });

  it("extracts the invoice v1 text", () => {
    const t = texts.invoice;
    for (const s of [
      "MERIDIAN OFFICE SUPPLIES LLC", "Invoice Number: INV-2025-0847", "Issue Date: 2025-09-14",
      "Due Date: 2025-10-14", "Payment Terms: Net 30", "Subtotal: $4,815.00", "Total Due: $5,230.29",
    ]) expect(t).toContain(s);
  });
  it("extracts the invoice v2 text, which differs only where expected", () => {
    const t = texts.invoiceV2;
    expect(t).toContain("INVOICE (REVISED)");
    expect(t).toContain("Due Date: 2025-11-13");
    expect(t).toContain("Total Due: $6,126.45");
    expect(t).toContain("Payment Terms: Net 60");
    expect(t).toContain("Issue Date: 2025-09-14");
    // The revised date appears twice: the issue date line and the "supersedes" sentence.
    expect(t.split("2025-09-14")).toHaveLength(3);
  });
  it("extracts the lease text, including the wrapped term sentence", () => {
    const t = texts.lease;
    expect(t).toContain("Dana Okafor");
    expect(t).toContain("twenty-four (24)\nmonths, commencing on March 1, 2025");
    expect(t).toContain("monthly rent of $2,350.00");
    expect(t).toContain("$3,525.00 as a security deposit");
  });
  it("extracts the market report text and has no income figure", () => {
    const t = texts.report;
    expect(t).toContain("Reporting Period: Q3 2025");
    expect(t).toContain("Market Area: Eastport-Harborview Submarket");
    expect(t).toContain("vacancy rate declined to 4.2%");
    expect(t).toContain("one-bedroom unit reached $1,985 per month");
    expect(t).toContain("year-over-year increase of 3.8%");
    expect(t.toLowerCase()).not.toContain("household income");
  });

  it("fails permanently on bytes that are not a PDF", async () => {
    await expect(parsePdfText(new Uint8Array(Buffer.from("this is not a pdf at all")))).rejects.toBeInstanceOf(PermanentError);
  });
});

const found = (field: string, raw: string, normalized: string, evidence: string): RawFieldResult => ({
  field, raw_value: raw, normalized_value: normalized, evidence, not_found_reason: null,
});
const notFound = (field: string, reason: string): RawFieldResult => ({
  field, raw_value: null, normalized_value: null, evidence: null, not_found_reason: reason,
});

describe("the validation pipeline against real parsed fixture text", () => {
  const config = loadFieldConfig();
  const run = (type: DocumentType, key: keyof typeof files, results: RawFieldResult[]) =>
    buildValues(config[type], results, texts[key]).values;

  it("accepts correct invoice v1 answers and stores verbatim evidence with correct offsets", () => {
    const values = run("invoice", "invoice", [
      found("invoice_number", "INV-2025-0847", "INV-2025-0847", "Invoice Number: INV-2025-0847"),
      found("issue_date", "2025-09-14", "2025-09-14", "Issue Date: 2025-09-14"),
      found("due_date", "2025-10-14", "2025-10-14", "Due Date: 2025-10-14"),
      found("vendor_name", "MERIDIAN OFFICE SUPPLIES LLC", "MERIDIAN OFFICE SUPPLIES LLC", "MERIDIAN OFFICE SUPPLIES LLC"),
      found("total_amount", "$5,230.29", "5230.29", "Total Due: $5,230.29"),
    ]);
    expect(values.every((v) => v.gapReason === null)).toBe(true);
    expect(Object.fromEntries(values.map((v) => [v.field, v.value]))).toMatchObject({ due_date: "2025-10-14", total_amount: "5230.29" });
    for (const v of values) expect(texts.invoice.slice(v.evidenceStart ?? -1, v.evidenceEnd ?? -1)).toBe(v.evidence);
  });

  it("accepts the revised invoice and keeps the repeated date's evidence on the label line", () => {
    const values = run("invoice", "invoiceV2", [
      found("issue_date", "2025-09-14", "2025-09-14", "Issue Date: 2025-09-14"),
      found("due_date", "2025-11-13", "2025-11-13", "Due Date: 2025-11-13"),
      found("total_amount", "$6,126.45", "6126.45", "Total Due: $6,126.45"),
    ]);
    expect(values.find((v) => v.field === "due_date")?.value).toBe("2025-11-13");
    expect(values.find((v) => v.field === "total_amount")?.value).toBe("6126.45");
    expect(values.find((v) => v.field === "issue_date")?.evidenceStart).toBe(texts.invoiceV2.indexOf("Issue Date:"));
  });

  it("rejects the v1 total when quoted against the v2 text", () => {
    const [v] = buildValues([{ field: "total_amount", type: "money" }],
      [found("total_amount", "$5,230.29", "5230.29", "Total Due: $5,230.29")], texts.invoiceV2).values;
    expect(v?.value).toBeNull();
    expect(v?.gapReason).toBe("Evidence not found verbatim in document text.");
  });

  it("accepts the lease answers, including the wrapped and spelled-out term", () => {
    const values = run("lease", "lease", [
      found("tenant_name", "Dana Okafor", "Dana Okafor", "Dana Okafor (\"Tenant\")"),
      found("monthly_rent", "$2,350.00", "2350.00", "monthly rent of $2,350.00"),
      found("security_deposit", "$3,525.00", "3525.00", "the sum of $3,525.00 as a security deposit"),
      found("lease_start", "March 1, 2025", "2025-03-01", "commencing on March 1, 2025"),
      found("term_months", "24", "24", "twenty-four (24) months"),
    ]);
    expect(Object.fromEntries(values.map((v) => [v.field, v.value]))).toEqual({
      tenant_name: "Dana Okafor", monthly_rent: "2350.00", security_deposit: "3525.00", lease_start: "2025-03-01", term_months: "24",
    });
    expect(values.find((v) => v.field === "term_months")?.evidence).toBe("twenty-four (24)\nmonths");
  });

  it("accepts the market report answers and keeps median_household_income as a gap", () => {
    const values = run("market_report", "report", [
      found("report_quarter", "Q3 2025", "Q3 2025", "Reporting Period: Q3 2025"),
      found("market_area", "Eastport-Harborview Submarket", "Eastport-Harborview Submarket", "Market Area: Eastport-Harborview Submarket"),
      found("vacancy_rate", "4.2%", "4.2", "vacancy rate declined to 4.2%"),
      found("average_rent_1br", "$1,985", "1985.00", "one-bedroom unit reached $1,985 per month"),
      found("year_over_year_rent_growth", "3.8%", "3.8", "year-over-year increase of 3.8%"),
      notFound("median_household_income", "No household income figure in the text"),
    ]);
    expect(values.find((v) => v.field === "vacancy_rate")?.value).toBe("4.2");
    expect(values.find((v) => v.field === "average_rent_1br")?.value).toBe("1985.00");
    const income = values.find((v) => v.field === "median_household_income");
    expect(income).toMatchObject({ value: null, gapReason: "No household income figure in the text" });
  });

  it("turns a hallucinated income into a gap", () => {
    const [v] = buildValues([{ field: "median_household_income", type: "money" }],
      [found("median_household_income", "$85,000", "85000.00", "Median household income: $85,000")], texts.report).values;
    expect(v).toMatchObject({ value: null, gapReason: "Evidence not found verbatim in document text." });
  });

  it("gaps a case-changed quote against real text", () => {
    const [v] = buildValues([{ field: "due_date", type: "date" }],
      [found("due_date", "2025-10-14", "2025-10-14", "due date: 2025-10-14")], texts.invoice).values;
    expect(v?.gapReason).toBe("Evidence not found verbatim in document text.");
  });
});
