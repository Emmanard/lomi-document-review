/*
 * Live extraction check against a real provider. Not part of CI: it spends tokens.
 *
 *   LLM_API_KEY=... LLM_MODEL=... pnpm e2e:live
 *   (LLM_BASE_URL defaults to OpenRouter; LLM_TIMEOUT_MS defaults to 45000.)
 *
 * It parses the three v1 fixtures, runs the real provider and the same validation
 * pipeline the worker uses (no database, no Redis), prints a table per document and
 * asserts tolerant expected values. Expected values live here only; production code
 * never sees them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildValues, createProvider, parsePdfText } from "../packages/extraction/dist/index.js";
import type { ValueToStore } from "../packages/extraction/dist/index.js";
import { documentTypeSchema, fixturesDir, loadFieldConfig } from "../packages/shared/dist/index.js";
import type { DocumentType } from "../packages/shared/dist/index.js";

interface ManifestEntry {
  id: string;
  type: string;
  title: string;
  versions: { version: number; file: string }[];
}

/** "gap" means: no value, with a non-empty reason. */
type Expected = string | "gap";

const EXPECTED: Record<string, Record<string, Expected>> = {
  "doc-invoice-001": {
    invoice_number: "INV-2025-0847",
    issue_date: "2025-09-14",
    due_date: "2025-10-14",
    vendor_name: "Meridian Office Supplies LLC",
    total_amount: "5230.29",
  },
  "doc-lease-001": {
    tenant_name: "Dana Okafor",
    monthly_rent: "2350.00",
    security_deposit: "3525.00",
    lease_start: "2025-03-01",
    term_months: "24",
  },
  "doc-report-001": {
    report_quarter: "Q3 2025",
    market_area: "Eastport-Harborview Submarket",
    vacancy_rate: "4.2",
    average_rent_1br: "1985.00",
    year_over_year_rent_growth: "3.8",
    median_household_income: "gap",
  },
};

const squash = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/** Tolerant comparison: numbers by value, strings case/whitespace-insensitively (containment allowed). */
function matches(fieldType: string, actual: string, expected: string): boolean {
  if (fieldType === "money" || fieldType === "number" || fieldType === "percent") {
    return Math.abs(Number(actual) - Number(expected)) < 0.005;
  }
  if (fieldType === "date") return actual === expected;
  const a = squash(actual);
  const e = squash(expected);
  return a === e || a.includes(e) || e.includes(a);
}

const out = (s = ""): void => {
  process.stdout.write(s + "\n");
};
const cut = (s: string | null, n: number): string => {
  const flat = (s ?? "").replace(/\s+/g, " ");
  return flat.length > n ? flat.slice(0, n - 1) + "~" : flat;
};
const pad = (s: string, n: number): string => s.padEnd(n);

function printTable(rows: ValueToStore[]): void {
  const w = { field: 28, value: 30, evidence: 52, gap: 46 };
  out(`${pad("FIELD", w.field)} ${pad("VALUE", w.value)} ${pad("EVIDENCE", w.evidence)} GAP REASON`);
  out("-".repeat(w.field + w.value + w.evidence + w.gap + 3));
  for (const r of rows) {
    out(`${pad(r.field, w.field)} ${pad(cut(r.value, w.value - 1), w.value)} ${pad(cut(r.evidence, w.evidence - 1), w.evidence)} ${cut(r.gapReason, w.gap)}`);
  }
}

async function main(): Promise<number> {
  const apiKey = process.env["LLM_API_KEY"] ?? "";
  if (!apiKey.trim()) {
    out("LLM_API_KEY is not set. Export LLM_API_KEY and LLM_MODEL (and optionally LLM_BASE_URL) and run again.");
    return 2;
  }
  const timeoutMs = Number(process.env["LLM_TIMEOUT_MS"] ?? "45000");
  const provider = createProvider({
    baseUrl: process.env["LLM_BASE_URL"] ?? "https://openrouter.ai/api/v1",
    model: process.env["LLM_MODEL"] ?? "",
    apiKey,
    timeoutMs,
  });

  const dir = fixturesDir();
  const fieldConfig = loadFieldConfig(dir);
  const manifest = JSON.parse(readFileSync(join(dir, "documents.json"), "utf8")) as ManifestEntry[];

  out(`model: ${provider.model}`);
  let failures = 0;
  let checks = 0;

  for (const doc of manifest) {
    const type: DocumentType = documentTypeSchema.parse(doc.type);
    const v1 = doc.versions.find((v) => v.version === 1);
    if (!v1) continue;
    const text = await parsePdfText(new Uint8Array(readFileSync(join(dir, v1.file))));
    const fields = fieldConfig[type];

    out();
    out(`=== ${doc.id} (${type}) - ${doc.title}`);
    const started = Date.now();
    let built;
    try {
      const response = await provider.extract(
        { documentType: type, fields, text },
        { signal: AbortSignal.timeout(timeoutMs) },
      );
      built = buildValues(fields, response.fields, text);
      out(`call took ${((Date.now() - started) / 1000).toFixed(1)}s`);
    } catch (err) {
      out(`EXTRACTION ERROR: ${err instanceof Error ? err.message : String(err)}`);
      failures++;
      continue;
    }
    if (built.unknownFields.length) out(`dropped unknown fields: ${built.unknownFields.join(", ")}`);
    if (built.duplicateFields.length) out(`duplicate fields (kept first): ${built.duplicateFields.join(", ")}`);
    printTable(built.values);

    out();
    const expected = EXPECTED[doc.id] ?? {};
    for (const [field, want] of Object.entries(expected)) {
      checks++;
      const got = built.values.find((v) => v.field === field);
      let ok: boolean;
      let detail: string;
      if (want === "gap") {
        ok = !!got && got.value === null && !!got.gapReason;
        detail = `expected a gap, got ${got?.value === null ? `gap (${got.gapReason ?? ""})` : `value ${got?.value ?? "missing"}`}`;
      } else {
        ok = !!got && got.value !== null && matches(got.fieldType, got.value, want);
        detail = `expected ${want}, got ${got?.value ?? `gap (${got?.gapReason ?? "missing"})`}`;
      }
      if (!ok) failures++;
      out(`${ok ? "PASS" : "FAIL"}  ${field}: ${detail}`);
    }
  }

  out();
  out(failures === 0 ? `All ${checks} checks passed.` : `${failures} failure(s) out of ${checks} checks.`);
  return failures === 0 ? 0 : 1;
}

process.exitCode = await main();
