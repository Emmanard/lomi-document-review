#!/usr/bin/env node
/*
 * TEST TOOLING ONLY. Not part of the application and never used by it.
 *
 * A tiny stand-in for an OpenAI-compatible provider, used by scripts/chaos.sh and the
 * process-level integration tests. The stack is pointed at it only through LLM_BASE_URL
 * (for example http://host.docker.internal:4010/v1), so no production code path changes.
 *
 *   node scripts/mock-llm.mjs              # listens on MOCK_LLM_PORT (default 4010)
 *
 * POST /v1/chat/completions   answers for the three fixture document types by reading the
 *                             document text in the prompt (scripted, valid, with verbatim
 *                             evidence). median_household_income is reported as not found.
 * POST /__control             JSON: { delayMs?, failNext?, failAlways?, failStatus? }
 *                             delayMs      wait this long before answering
 *                             failNext     answer the next N calls with failStatus (default 503)
 *                             failAlways   answer every call with failStatus
 * GET  /__stats               { requests, ok, failed, inFlight, delayMs, failNext, failAlways }
 * GET  /healthz               { status: "ok" }
 *
 * Authorization headers are ignored and never logged.
 */
import { createServer } from "node:http";

const port = Number(process.env.MOCK_LLM_PORT ?? "4010");
const state = {
  delayMs: Number(process.env.MOCK_LLM_DELAY_MS ?? "0"),
  failNext: 0,
  failAlways: false,
  failStatus: 503,
  requests: 0,
  ok: 0,
  failed: 0,
  inFlight: 0,
};

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8,
  september: 9, october: 10, november: 11, december: 12,
};
const pad = (n) => String(n).padStart(2, "0");
const money = (raw) => {
  const s = raw.replace(/[$,\s]/g, "");
  return s.includes(".") ? s : `${s}.00`;
};
const longDate = (raw) => {
  const m = /^(\w+)\s+(\d{1,2}),\s*(\d{4})$/.exec(raw.trim());
  return m ? `${m[3]}-${pad(MONTHS[m[1].toLowerCase()] ?? 0)}-${pad(Number(m[2]))}` : raw;
};

/** field -> [regex with one capture group for the raw value, normalizer]. The quote is the matched span. */
const RULES = {
  invoice_number: [/Invoice Number: (\S+)/, (v) => v],
  issue_date: [/Issue Date: (\d{4}-\d{2}-\d{2})/, (v) => v],
  due_date: [/Due Date: (\d{4}-\d{2}-\d{2})/, (v) => v],
  vendor_name: [/^([A-Z][A-Z ]+ LLC)/m, (v) => v],
  total_amount: [/Total Due: (\$[\d,]+\.\d{2})/, money],
  tenant_name: [/and ([A-Z][a-z]+ [A-Z][a-z]+) \("Tenant"\)/, (v) => v],
  monthly_rent: [/monthly rent of (\$[\d,]+\.\d{2})/, money],
  security_deposit: [/the sum of (\$[\d,]+\.\d{2})/, money],
  lease_start: [/commencing on (\w+ \d{1,2}, \d{4})/, longDate],
  term_months: [/\((\d+)\)\s*months/, (v) => v],
  report_quarter: [/Reporting Period: (Q\d \d{4})/, (v) => v],
  market_area: [/Market Area: (.+)/, (v) => v.trim()],
  vacancy_rate: [/vacancy rate declined to ([\d.]+)%/, (v) => v],
  average_rent_1br: [/one-bedroom unit reached (\$[\d,]+)/, money],
  year_over_year_rent_growth: [/year-over-year increase of ([\d.]+)%/, (v) => v],
};

function answerFor(field, text) {
  const rule = RULES[field];
  const m = rule ? rule[0].exec(text) : null;
  if (!rule || !m || m[1] === undefined) {
    return { field, raw_value: null, normalized_value: null, evidence: null, not_found_reason: `${field} is not stated in the document.` };
  }
  const raw = field === "vacancy_rate" || field === "year_over_year_rent_growth" ? `${m[1]}%` : m[1];
  const evidence = m[0];
  // The percent rules capture without the sign; keep the quote verbatim and the raw value inside it.
  const rawInEvidence = evidence.includes(raw) ? raw : m[1];
  return {
    field,
    raw_value: rawInEvidence,
    normalized_value: rule[1](rawInEvidence.replace(/%$/, "")),
    evidence,
    not_found_reason: null,
  };
}

function buildCompletion(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const user = String(messages.filter((m) => m.role === "user").map((m) => m.content).join("\n"));
  const text = /<document>\n?([\s\S]*?)\n?<\/document>/.exec(user)?.[1] ?? "";
  const fields = [...user.matchAll(/^- (\w+) \(\w+\)$/gm)].map((m) => m[1]);
  const content = JSON.stringify({ fields: fields.map((f) => answerFor(f, text)) });
  return {
    id: "mock-completion",
    object: "chat.completion",
    model: body.model ?? "mock-model",
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (res, code, obj) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
};
const readBody = (req) =>
  new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
  });

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://mock");
  if (req.method === "GET" && url.pathname === "/healthz") return send(res, 200, { status: "ok" });
  if (req.method === "GET" && url.pathname === "/__stats") {
    const { delayMs, failNext, failAlways, requests, ok, failed, inFlight } = state;
    return send(res, 200, { requests, ok, failed, inFlight, delayMs, failNext, failAlways });
  }
  if (req.method === "POST" && url.pathname === "/__control") {
    const c = JSON.parse((await readBody(req)) || "{}");
    if (typeof c.delayMs === "number") state.delayMs = c.delayMs;
    if (typeof c.failNext === "number") state.failNext = c.failNext;
    if (typeof c.failAlways === "boolean") state.failAlways = c.failAlways;
    if (typeof c.failStatus === "number") state.failStatus = c.failStatus;
    return send(res, 200, { ok: true });
  }
  if (req.method === "POST" && url.pathname.endsWith("/chat/completions")) {
    const body = JSON.parse((await readBody(req)) || "{}");
    state.requests++;
    state.inFlight++;
    try {
      if (state.delayMs > 0) await sleep(state.delayMs);
      const fail = state.failAlways || state.failNext > 0;
      if (fail) {
        if (!state.failAlways) state.failNext--;
        state.failed++;
        return send(res, state.failStatus, { error: { code: state.failStatus, message: "mock provider: scripted failure", status: "UNAVAILABLE" } });
      }
      state.ok++;
      return send(res, 200, buildCompletion(body));
    } finally {
      state.inFlight--;
    }
  }
  return send(res, 404, { error: "not found" });
}).listen(port, "0.0.0.0", () => process.stdout.write(`mock-llm listening on ${port}\n`));
