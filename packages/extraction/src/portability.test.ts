/*
 * Provider portability: OpenAI-compatible endpoints differ in how they treat response_format and
 * in how they wrap the JSON. These tests use mocked response shapes to pin the behaviour.
 */
import { describe, expect, it } from "vitest";
import { PermanentError, TransientError } from "./errors.js";
import { OpenAiCompatibleProvider } from "./openai-provider.js";
import type { ExtractionRequest } from "./provider.js";
import { extractJson, parseModelOutput } from "./response.js";
import { GAP_EVIDENCE, buildValues } from "./validate.js";

const text = "Invoice Number: INV-1\nDue Date: 2025-10-14\n";
const request: ExtractionRequest = {
  documentType: "invoice",
  fields: [
    { field: "invoice_number", type: "string" },
    { field: "due_date", type: "date" },
  ],
  text,
};

const goodObject = {
  fields: [
    { field: "invoice_number", raw_value: "INV-1", normalized_value: "INV-1", evidence: "Invoice Number: INV-1", not_found_reason: null },
    { field: "due_date", raw_value: "2025-10-14", normalized_value: "2025-10-14", evidence: "Due Date: 2025-10-14", not_found_reason: null },
  ],
};
const goodJson = JSON.stringify(goodObject);

const completion = (content: unknown, extra: Record<string, unknown> = {}, finish = "stop"): Response =>
  new Response(JSON.stringify({ choices: [{ finish_reason: finish, message: { content, ...extra } }] }), { status: 200 });
const reject = (body: string, status = 400): Response => new Response(body, { status });
const signal = (): AbortSignal => new AbortController().signal;

function make(responses: Response[]) {
  const calls: { body: Record<string, unknown> }[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    calls.push({ body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    return next;
  }) as unknown as typeof fetch;
  const provider = new OpenAiCompatibleProvider({ baseUrl: "https://llm.example/v1", model: "m", apiKey: "k", fetchImpl });
  return { provider, calls };
}
const formatOf = (call: { body: Record<string, unknown> } | undefined): string | undefined =>
  (call?.body["response_format"] as { type?: string } | undefined)?.type;
const lastUserMessage = (call: { body: Record<string, unknown> } | undefined): string => {
  const msgs = (call?.body["messages"] as { role: string; content: string }[]) ?? [];
  return msgs.filter((m) => m.role === "user").map((m) => m.content).join("\n");
};

describe("1. JSON in fences or prose is accepted, and still validated", () => {
  const fenced = "```json\n" + goodJson + "\n```";
  it.each([
    ["bare JSON", goodJson],
    ["a fenced block", fenced],
    ["a fence without a language tag", "```\n" + goodJson + "\n```"],
    ["a fence surrounded by prose", `Sure! Here is the extraction you asked for:\n\n${fenced}\n\nLet me know if you need anything else.`],
    ["a bare object inside prose", `The result is ${goodJson}. Hope that helps!`],
    ["reasoning tags before the JSON", `<think>I should output {"fields": []} maybe</think>\n${goodJson}`],
    ["braces inside string values", JSON.stringify({ fields: [{ ...goodObject.fields[0], evidence: "Invoice Number: INV-1 {x}" }, goodObject.fields[1]] })],
    ["surrounding prose that itself contains braces", `Note {not json}.\n${goodJson}\nThanks {bye}`],
  ])("accepts %s", (_name, content) => {
    const out = parseModelOutput(content);
    expect(out.map((f) => f.field)).toEqual(["invoice_number", "due_date"]);
  });

  it("prefers the object with a fields array over other JSON in the text", () => {
    const out = parseModelOutput(`Meta: {"note": "x"}\n${goodJson}`);
    expect(out).toHaveLength(2);
  });

  it("still validates with zod: valid JSON of the wrong shape is a transient error", () => {
    expect(() => parseModelOutput('```json\n{"fields": [{"field": 3}]}\n```')).toThrow(TransientError);
    expect(() => parseModelOutput('Here: {"items": []}')).toThrow(/schema/);
    expect(() => parseModelOutput('{"fields": "nope"}')).toThrow(TransientError);
  });

  it("text with no JSON at all is a transient error", () => {
    expect(() => parseModelOutput("I cannot comply, sorry.")).toThrow(/not valid JSON/);
    expect(() => parseModelOutput("```json\n{ broken\n```")).toThrow(TransientError);
    expect(() => extractJson("")).toThrow();
  });

  it("works end to end through the adapter when a provider ignores response_format and answers with prose", async () => {
    const { provider, calls } = make([completion(`Here you go:\n\`\`\`json\n${goodJson}\n\`\`\`\nCheers`)]);
    const out = await provider.extract(request, { signal: signal() });
    expect(out.fields).toHaveLength(2);
    expect(formatOf(calls[0])).toBe("json_schema"); // it asked; the provider ignored it; still fine
  });

  it("accepts content delivered as a parsed object", async () => {
    const { provider } = make([completion(goodObject)]);
    expect((await provider.extract(request, { signal: signal() })).fields).toHaveLength(2);
  });
});

describe("2. response_format fallback ladder", () => {
  it("json_schema rejected falls back to JSON mode", async () => {
    const { provider, calls } = make([reject("Invalid parameter: response_format json_schema is not supported"), completion(goodJson)]);
    await provider.extract(request, { signal: signal() });
    expect(calls.map(formatOf)).toEqual(["json_schema", "json_object"]);
    expect(provider.responseMode).toBe("json_object");
  });

  it("JSON mode rejected falls back to a plain prompt asking for JSON, and remembers it", async () => {
    const { provider, calls } = make([
      reject("response_format json_schema is unsupported"),
      reject("This model does not support json_object response format"),
      completion(`\`\`\`json\n${goodJson}\n\`\`\``),
      completion(goodJson),
    ]);
    const out = await provider.extract(request, { signal: signal() });
    expect(out.fields).toHaveLength(2);
    expect(calls.map(formatOf)).toEqual(["json_schema", "json_object", undefined]);
    expect("response_format" in (calls[2]?.body ?? {})).toBe(false);
    expect(lastUserMessage(calls[2])).toMatch(/Return ONLY a single JSON object/);
    expect(lastUserMessage(calls[0])).not.toMatch(/Return ONLY a single JSON object/);
    expect(provider.responseMode).toBe("plain");
    expect(out.meta).toMatchObject({ mode: "plain", httpStatus: 200 });

    await provider.extract(request, { signal: signal() }); // remembered: goes straight to plain
    expect(calls.map(formatOf)).toEqual(["json_schema", "json_object", undefined, undefined]);
  });

  it("handles temperature and both format rejections in one call", async () => {
    const { provider, calls } = make([
      reject("temperature is not allowed"),
      reject("response_format json_schema unsupported"),
      reject("json mode is not enabled for this model"),
      completion(goodJson),
    ]);
    await provider.extract(request, { signal: signal() });
    expect(calls).toHaveLength(4);
    expect(provider.responseMode).toBe("plain");
    expect(provider.temperatureEnabled).toBe(false);
  });

  it("an error after the last rung is not retried forever", async () => {
    const { provider, calls } = make([
      reject("response_format json_schema unsupported"),
      reject("json_object unsupported"),
      reject("response_format is not supported at all"),
    ]);
    await expect(provider.extract(request, { signal: signal() })).rejects.toBeInstanceOf(PermanentError);
    expect(calls).toHaveLength(3);
  });

  it("a 400 unrelated to the response format is not downgraded", async () => {
    const { provider, calls } = make([reject("model not found")]);
    await expect(provider.extract(request, { signal: signal() })).rejects.toBeInstanceOf(PermanentError);
    expect(calls).toHaveLength(1);
    expect(provider.responseMode).toBe("json_schema");
  });

  it("a provider that accepts the unknown field and returns JSON needs no fallback", async () => {
    const { provider, calls } = make([completion(goodJson)]);
    await provider.extract(request, { signal: signal() });
    expect(calls).toHaveLength(1);
    expect(provider.responseMode).toBe("json_schema");
  });
});

describe("3. empty content, refusals and blocked responses", () => {
  it("empty or whitespace content is a transient error (a retry may succeed)", async () => {
    for (const content of ["", "   \n", null]) {
      const { provider } = make([completion(content)]);
      await expect(provider.extract(request, { signal: signal() })).rejects.toThrow(TransientError);
    }
    const { provider } = make([completion("", {}, "stop")]);
    await expect(provider.extract(request, { signal: signal() })).rejects.toThrow(/no message content/);
  });

  it("no choices is a transient error", async () => {
    const { provider } = make([new Response(JSON.stringify({ choices: [] }), { status: 200 })]);
    await expect(provider.extract(request, { signal: signal() })).rejects.toThrow(/no choices/);
  });

  it("a refusal is a permanent error with a clear message (retrying will not change it)", async () => {
    const { provider } = make([completion(null, { refusal: "I can't help with that request." })]);
    const err = await provider.extract(request, { signal: signal() }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermanentError);
    expect((err as Error).message).toContain("declined to process this document");
    expect((err as Error).message).toContain("I can't help with that request.");
    expect((err as PermanentError).details.rawResponse).toContain("refusal");
  });

  it("a content-filtered response is a permanent error", async () => {
    const { provider } = make([completion("", {}, "content_filter")]);
    await expect(provider.extract(request, { signal: signal() })).rejects.toBeInstanceOf(PermanentError);
  });

  it("a truncated response is transient; a 200 carrying an error object is transient", async () => {
    const cut = make([completion("{", {}, "length")]);
    await expect(cut.provider.extract(request, { signal: signal() })).rejects.toThrow(/truncated/);
    const err = make([new Response(JSON.stringify({ error: { message: "upstream hiccup" } }), { status: 200 })]);
    await expect(err.provider.extract(request, { signal: signal() })).rejects.toBeInstanceOf(TransientError);
  });

  it("prose with no JSON keeps the prompt and raw response for debugging", async () => {
    const { provider } = make([completion("I am unable to produce JSON today.")]);
    const err = await provider.extract(request, { signal: signal() }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransientError);
    expect((err as TransientError).details.rawResponse).toContain("unable to produce JSON");
    expect((err as TransientError).details.prompt).toContain("[user]");
  });
});

describe("4. evidence validation stays mandatory for every provider and mode", () => {
  const lying = {
    fields: [
      { field: "invoice_number", raw_value: "INV-999", normalized_value: "INV-999", evidence: "Invoice Number: INV-999", not_found_reason: null },
      goodObject.fields[1],
    ],
  };

  it.each([
    ["json_schema", () => [completion(JSON.stringify(lying))]],
    ["json_object", () => [reject("response_format json_schema unsupported"), completion(JSON.stringify(lying))]],
    ["plain, with prose and a fence", () => [
      reject("response_format json_schema unsupported"),
      reject("json_object unsupported"),
      completion("Sure!\n```json\n" + JSON.stringify(lying) + "\n```"),
    ]],
  ])("a fabricated quote becomes a gap in %s mode", async (_mode, responses) => {
    const { provider } = make(responses());
    const out = await provider.extract(request, { signal: signal() });
    const built = buildValues(request.fields, out.fields, text);
    expect(built.values[0]).toMatchObject({ field: "invoice_number", value: null, gapReason: GAP_EVIDENCE });
    expect(built.values[1]).toMatchObject({ field: "due_date", value: "2025-10-14", gapReason: null });
  });

  it("the adapter never marks anything verified: it returns raw model fields only", async () => {
    const { provider } = make([completion(JSON.stringify(lying))]);
    const out = await provider.extract(request, { signal: signal() });
    // The fabricated value is still present in the raw output; only the pipeline removes it.
    expect(out.fields[0]?.normalized_value).toBe("INV-999");
  });
});
