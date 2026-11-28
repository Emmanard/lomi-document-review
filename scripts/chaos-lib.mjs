#!/usr/bin/env node
/*
 * TEST TOOLING ONLY. Small JSON helpers for scripts/chaos.sh (so the shell script needs no jq).
 * Usage: node scripts/chaos-lib.mjs <command> [args...]
 */
const API = process.env.CHAOS_API ?? "http://localhost:3000";
const MOCK = process.env.CHAOS_MOCK ?? "http://localhost:4010";

const get = async (path) => {
  const res = await fetch(`${API}${path}`);
  if (!res.ok) throw new Error(`GET ${path} -> HTTP ${res.status}`);
  return res.json();
};

const [cmd, ...args] = process.argv.slice(2);
const out = (s) => process.stdout.write(`${s}\n`);

switch (cmd) {
  case "list-ids": {
    for (const d of await get("/documents")) out(d.id);
    break;
  }
  case "status": {
    const d = await get(`/documents/${encodeURIComponent(args[0])}`);
    out(d.version.status);
    break;
  }
  case "detail": {
    const d = await get(`/documents/${encodeURIComponent(args[0])}`);
    out(`${d.version.status} attempt=${d.version.attempt} canRetry=${d.version.canRetry} values=${d.values.length}`);
    break;
  }
  case "value-count": {
    const d = await get(`/documents/${encodeURIComponent(args[0])}`);
    const fields = d.values.map((v) => v.field);
    out(`${d.values.length} ${new Set(fields).size}`); // total and distinct: equal means no duplicates
    break;
  }
  case "snapshot": {
    // One line per value: ids, status and review of the current version. Compared before and after a fault.
    const lines = [];
    for (const id of args) {
      const d = await get(`/documents/${encodeURIComponent(id)}`);
      for (const v of d.values) {
        const r = v.review ? `${v.review.action}:${v.review.correctedValue ?? ""}:${v.review.createdAt}` : "-";
        lines.push(`${id}|v${d.version.number}|${v.field}|${v.id}|${v.status}|${r}`);
      }
    }
    for (const l of lines.sort()) out(l);
    break;
  }
  case "unsettled": {
    // Documents that are stuck: queued or extracting, or failed without a way to retry.
    for (const d of await get("/documents")) {
      if (d.status === "queued" || d.status === "extracting") out(`${d.id}:${d.status}`);
      if (d.status === "failed") {
        const det = await get(`/documents/${encodeURIComponent(d.id)}`);
        if (!det.version.canRetry) out(`${d.id}:failed-not-retryable`);
      }
    }
    break;
  }
  case "summary": {
    for (const d of await get("/documents")) out(`  ${d.id.padEnd(40)} ${d.status.padEnd(10)} ${JSON.stringify(d.progress)}`);
    break;
  }
  case "approve-first": {
    const d = await get(`/documents/${encodeURIComponent(args[0])}`);
    const v = d.values[0];
    const res = await fetch(`${API}/values/${v.id}/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "approve" }),
    });
    if (!res.ok) throw new Error(`review failed: HTTP ${res.status}`);
    out(v.id);
    break;
  }
  case "retry": {
    const res = await fetch(`${API}/documents/${encodeURIComponent(args[0])}/retry`, { method: "POST" });
    out(`${res.status}`);
    break;
  }
  case "mock-inflight": {
    const s = await (await fetch(`${MOCK}/__stats`)).json();
    out(String(s.inFlight));
    break;
  }
  default:
    process.stderr.write("unknown command\n");
    process.exit(2);
}
