import { describe, expect, it } from "vitest";
import { PermanentError, TransientError } from "./errors.js";
import { OpenAiCompatibleProvider } from "./openai-provider.js";
import type { ExtractionRequest } from "./provider.js";

const request: ExtractionRequest = {
  documentType: "invoice",
  fields: [{ field: "due_date", type: "date" }],
  text: "Due Date: 2025-10-14",
};
const goodContent = JSON.stringify({
  fields: [{ field: "due_date", raw_value: "2025-10-14", normalized_value: "2025-10-14", evidence: "Due Date: 2025-10-14", not_found_reason: null }],
});
const ok = (content: string = goodContent): Response =>
  new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }), { status: 200 });
const signal = (): AbortSignal => new AbortController().signal;

function make(responses: (Response | Error)[]) {
  const calls: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown>, headers: init.headers as Record<string, string> });
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  const provider = new OpenAiCompatibleProvider({ baseUrl: "https://llm.example/v1/", model: "m", apiKey: "k", fetchImpl });
  return { provider, calls };
}

describe("OpenAiCompatibleProvider", () => {
  it("posts to chat/completions with temperature 0 and a json_schema response format", async () => {
    const { provider, calls } = make([ok()]);
    const out = await provider.extract(request, { signal: signal() });
    expect(calls[0]?.url).toBe("https://llm.example/v1/chat/completions");
    expect(calls[0]?.headers["authorization"]).toBe("Bearer k");
    expect(calls[0]?.body["temperature"]).toBe(0);
    const rf = calls[0]?.body["response_format"] as { type: string };
    expect(rf.type).toBe("json_schema");
    expect(out.fields[0]?.normalized_value).toBe("2025-10-14");
    expect(out.prompt).toContain("Due Date: 2025-10-14");
    expect(out.rawResponse).toContain("choices");
  });

  it("falls back to JSON mode when the provider rejects json_schema, and remembers it", async () => {
    const reject = new Response(JSON.stringify({ error: { message: "response_format json_schema is not supported" } }), { status: 400 });
    const { provider, calls } = make([reject, ok(), ok()]);
    await provider.extract(request, { signal: signal() });
    expect(calls.map((c) => (c.body["response_format"] as { type: string }).type)).toEqual(["json_schema", "json_object"]);
    expect(provider.responseMode).toBe("json_object");
    await provider.extract(request, { signal: signal() });
    expect((calls[2]?.body["response_format"] as { type: string }).type).toBe("json_object");
  });

  it("retries once without temperature when the provider rejects it, and remembers", async () => {
    const reject = new Response(JSON.stringify({ error: { message: "Unsupported value: temperature does not support 0" } }), { status: 400 });
    const { provider, calls } = make([reject, ok(), ok()]);
    const out = await provider.extract(request, { signal: signal() });
    expect("temperature" in (calls[0]?.body ?? {})).toBe(true);
    expect("temperature" in (calls[1]?.body ?? {})).toBe(false);
    expect(provider.temperatureEnabled).toBe(false);
    expect(out.meta).toMatchObject({ mode: "json_schema", httpStatus: 200, temperatureSent: false });
    await provider.extract(request, { signal: signal() });
    expect("temperature" in (calls[2]?.body ?? {})).toBe(false);
  });

  it("also treats a 'sampling' complaint as a temperature rejection", async () => {
    const reject = new Response("invalid sampling parameter", { status: 400 });
    const { provider, calls } = make([reject, ok()]);
    await provider.extract(request, { signal: signal() });
    expect(calls).toHaveLength(2);
  });

  it("can adapt to both a temperature and a response format rejection in one call", async () => {
    const t = new Response("temperature not allowed", { status: 400 });
    const f = new Response("response_format json_schema unsupported", { status: 400 });
    const { provider, calls } = make([t, f, ok()]);
    await provider.extract(request, { signal: signal() });
    expect(calls).toHaveLength(3);
    expect(provider.responseMode).toBe("json_object");
    expect(provider.temperatureEnabled).toBe(false);
  });

  it("does not retry a 400 that is about neither, and never sets max_tokens", async () => {
    const { provider, calls } = make([new Response("bad model", { status: 400 })]);
    await expect(provider.extract(request, { signal: signal() })).rejects.toBeInstanceOf(PermanentError);
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0]?.body ?? {})).not.toContain("max_tokens");
    expect(Object.keys(calls[0]?.body ?? {})).not.toContain("max_completion_tokens");
  });

  it("reports mode and HTTP status on errors for logging", async () => {
    const { provider } = make([new Response("busy", { status: 503 })]);
    try {
      await provider.extract(request, { signal: signal() });
      expect.unreachable();
    } catch (e) {
      expect((e as TransientError).details).toMatchObject({ mode: "json_schema", httpStatus: 503 });
    }
  });

  it("treats other 400s as permanent", async () => {
    const { provider } = make([new Response("unknown model", { status: 400 })]);
    await expect(provider.extract(request, { signal: signal() })).rejects.toBeInstanceOf(PermanentError);
  });

  it.each([401, 403])("treats HTTP %i as permanent", async (status) => {
    const { provider } = make([new Response("no", { status })]);
    await expect(provider.extract(request, { signal: signal() })).rejects.toBeInstanceOf(PermanentError);
  });

  it.each([408, 429, 500, 503])("treats HTTP %i as transient", async (status) => {
    const { provider } = make([new Response("busy", { status })]);
    await expect(provider.extract(request, { signal: signal() })).rejects.toBeInstanceOf(TransientError);
  });

  it("treats a network failure as transient", async () => {
    const { provider } = make([new TypeError("fetch failed")]);
    await expect(provider.extract(request, { signal: signal() })).rejects.toThrow(/LLM request failed/);
  });

  it("rethrows the original error when the call was aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const abort = new DOMException("aborted", "AbortError");
    const { provider } = make([abort]);
    await expect(provider.extract(request, { signal: ac.signal })).rejects.toBe(abort);
  });

  it("treats invalid JSON content as transient and keeps prompt and raw response", async () => {
    const { provider } = make([ok("sorry, no")]);
    try {
      await provider.extract(request, { signal: signal() });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(TransientError);
      const d = (e as TransientError).details;
      expect(d.prompt).toContain("[system]");
      expect(d.rawResponse).toContain("sorry, no");
    }
  });

  it("treats a 200 with an error body, empty content and truncation as transient", async () => {
    const errBody = new Response(JSON.stringify({ error: { message: "upstream died" } }), { status: 200 });
    const empty = new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }), { status: 200 });
    const cut = new Response(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "{" } }] }), { status: 200 });
    for (const r of [errBody, empty, cut]) {
      const { provider } = make([r]);
      await expect(provider.extract(request, { signal: signal() })).rejects.toBeInstanceOf(TransientError);
    }
  });

  it("accepts content delivered as an array of parts", async () => {
    const parts = new Response(JSON.stringify({ choices: [{ message: { content: [{ text: goodContent }] } }] }), { status: 200 });
    const { provider } = make([parts]);
    expect((await provider.extract(request, { signal: signal() })).fields).toHaveLength(1);
  });
});
