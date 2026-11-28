/*
 * Live extraction check against a real provider. Not part of CI: it spends tokens.
 *
 *   LLM_API_KEY=... LLM_MODEL=... pnpm e2e:live
 *   (LLM_BASE_URL defaults to Google's OpenAI-compatible endpoint; LLM_TIMEOUT_MS defaults to 45000.)
 *
 * It parses the three v1 fixtures, runs the real provider and the same validation
 * pipeline the worker uses (no database, no Redis), prints a table per document and
 * asserts tolerant expected values. It then extracts invoice v2, treats every v1 value
 * as approved, runs the pure carry-over planner and asserts 3 carried over and 2 pending. Expected values live here only; production code
 * never sees them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TransientError, buildValues, createProvider, parsePdfText, planCarryOver } from "../packages/extraction/dist/index.js";
import type { BaseValue, ExtractionProvider, ExtractionRequest, ValueToStore } from "../packages/extraction/dist/index.js";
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
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const RETRY_DELAYS_MS = [2000, 5000, 15000, 30000]; // five attempts in total, like the worker (shorter waits)

/** Provider timeouts surface as TimeoutError/AbortError; 5xx, 429 and network errors are TransientError. */
function isTransient(err: unknown): boolean {
  if (err instanceof TransientError) return true;
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

/** Calls the provider, retrying transient errors up to 5 attempts with a short backoff. */
async function extractWithRetry(
  provider: ExtractionProvider,
  request: ExtractionRequest,
  timeoutMs: number,
  label: string,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await provider.extract(request, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      const delay = RETRY_DELAYS_MS[attempt - 1];
      if (!isTransient(err) || delay === undefined) throw err;
      out(`${label}: transient error (${err instanceof Error ? err.message : String(err)}); retry ${attempt}/${RETRY_DELAYS_MS.length} in ${delay / 1000}s`);
      await sleep(delay);
    }
  }
}

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/";

function printTable(rows: ValueToStore[]): void {
  const w = { field: 28, value: 30, evidence: 52, len: 4, gap: 46 };
  out(`${pad("FIELD", w.field)} ${pad("VALUE", w.value)} ${pad("EVIDENCE", w.evidence)} ${pad("LEN", w.len)} GAP REASON`);
  out("-".repeat(w.field + w.value + w.evidence + w.len + w.gap + 4));
  for (const r of rows) {
    const len = r.evidence === null ? "" : String(r.evidence.length);
    out(`${pad(r.field, w.field)} ${pad(cut(r.value, w.value - 1), w.value)} ${pad(cut(r.evidence, w.evidence - 1), w.evidence)} ${pad(len, w.len)} ${cut(r.gapReason, w.gap)}`);
  }
  const lens = rows.flatMap((r) => (r.evidence === null ? [] : [r.evidence.length]));
  if (lens.length > 0) {
    out(`quote length: avg ${(lens.reduce((a, b) => a + b, 0) / lens.length).toFixed(0)}, max ${Math.max(...lens)} characters`);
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
    baseUrl: process.env["LLM_BASE_URL"] ?? DEFAULT_BASE_URL,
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
  const v1Invoice: { values: ValueToStore[] } = { values: [] };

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
      const response = await extractWithRetry(provider, { documentType: type, fields, text }, timeoutMs, doc.id);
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
    if (doc.id === "doc-invoice-001") v1Invoice.values = built.values;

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

  // Re-extraction: invoice v2, with every v1 value treated as approved.
  const invoice = manifest.find((d) => d.id === "doc-invoice-001");
  const v2 = invoice?.versions.find((v) => v.version === 2);
  if (invoice && v2 && v1Invoice.values.length > 0) {
    out();
    out("=== doc-invoice-001 v2 (re-extraction and carry-over)");
    const fields = fieldConfig.invoice;
    const text2 = await parsePdfText(new Uint8Array(readFileSync(join(dir, v2.file))));
    try {
      const response = await extractWithRetry(provider, { documentType: "invoice", fields, text: text2 }, timeoutMs, "doc-invoice-001 v2");
      const built2 = buildValues(fields, response.fields, text2);
      printTable(built2.values);

      const base: BaseValue[] = v1Invoice.values.map((v) => ({
        id: `v1-${v.field}`,
        field: v.field,
        value: v.value,
        evidence: v.evidence,
        review: { id: `review-${v.field}`, action: "approved", correctedValue: null, note: null },
      }));
      const plan = planCarryOver(
        base,
        built2.values.map((v) => ({ field: v.field, value: v.value, evidence: v.evidence })),
        text2,
      );
      const carried = plan.filter((d) => d.carryReview !== null).map((d) => d.field).sort();
      const pending = plan.filter((d) => d.carryReview === null).map((d) => d.field).sort();
      out();
      out(`carried over (${carried.length}): ${carried.join(", ")}`);
      out(`pending      (${pending.length}): ${pending.join(", ")}`);

      const wantCarried = ["invoice_number", "issue_date", "vendor_name"];
      const wantPending = ["due_date", "total_amount"];
      const check = (ok: boolean, label: string, detail: string): void => {
        checks++;
        if (!ok) failures++;
        out(`${ok ? "PASS" : "FAIL"}  ${label}: ${detail}`);
      };
      check(JSON.stringify(carried) === JSON.stringify(wantCarried), "v2 carried over", `expected ${wantCarried.join(", ")}`);
      check(JSON.stringify(pending) === JSON.stringify(wantPending), "v2 pending", `expected ${wantPending.join(", ")}`);
      const due = built2.values.find((v) => v.field === "due_date");
      const total = built2.values.find((v) => v.field === "total_amount");
      check(due?.value === "2025-11-13", "v2 due_date", `expected 2025-11-13, got ${due?.value ?? "gap"}`);
      check(total?.value !== null && total !== undefined && Math.abs(Number(total.value) - 6126.45) < 0.005, "v2 total_amount", `expected 6126.45, got ${total?.value ?? "gap"}`);
    } catch (err) {
      out(`EXTRACTION ERROR: ${err instanceof Error ? err.message : String(err)}`);
      failures++;
    }
  }

  out();
  out(failures === 0 ? `All ${checks} checks passed.` : `${failures} failure(s) out of ${checks} checks.`);
  return failures === 0 ? 0 : 1;
}

process.exitCode = await main();
