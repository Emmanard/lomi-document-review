import { PermanentError, TransientError, type CallDetails } from "./errors.js";
import { buildUserPrompt, renderPrompt, responseJsonSchema, SYSTEM_PROMPT } from "./prompt.js";
import type { ExtractionProvider, ExtractionRequest, ExtractionResponse } from "./provider.js";
import { parseModelOutput } from "./response.js";

export interface OpenAiProviderOptions {
  baseUrl: string;
  model: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

/** Ladder of response formats, strictest first. "plain" sends no response_format and only asks for JSON in the prompt. */
type Mode = "json_schema" | "json_object" | "plain";
const NEXT_MODE: Record<Mode, Mode | null> = { json_schema: "json_object", json_object: "plain", plain: null };

interface HttpResult {
  status: number;
  body: string;
}

const FORMAT_REJECTION = /response_format|json_schema|json_object|json[ _-]?mode|structured|schema|unsupported/i;
const TEMPERATURE_REJECTION = /temperature|sampling/i;
const PLAIN_MODE_SUFFIX =
  '\n\nReturn ONLY a single JSON object of the form {"fields": [...]}. No markdown fences, no explanation, no text before or after it.';
const snippet = (s: string): string => s.replace(/\s+/g, " ").slice(0, 200);

/**
 * OpenAI-compatible chat completions adapter, written to work with providers that support,
 * ignore or reject `response_format`.
 *
 * - It sends temperature 0 and asks for structured outputs (json_schema) first. If the
 *   provider answers 400/422 naming temperature or sampling, the call is retried without it;
 *   if it names the response format, it steps down json_schema -> json_object -> plain
 *   (no response_format, JSON requested in the prompt). Each discovery is remembered.
 * - A provider that silently ignores response_format may answer with prose or a fenced block;
 *   the JSON is extracted tolerantly (see parseModelOutput).
 * - Whatever the mode, the output is validated with zod here and checked against the document
 *   by the validation pipeline afterwards, so no provider's answer is trusted.
 * - max_tokens is deliberately not set.
 */
export class OpenAiCompatibleProvider implements ExtractionProvider {
  readonly model: string;
  private mode: Mode = "json_schema";
  private sendTemperature = true;
  private readonly url: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OpenAiProviderOptions) {
    this.model = opts.model;
    this.apiKey = opts.apiKey;
    this.url = `${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get responseMode(): Mode {
    return this.mode;
  }

  get temperatureEnabled(): boolean {
    return this.sendTemperature;
  }

  async extract(request: ExtractionRequest, opts: { signal: AbortSignal }): Promise<ExtractionResponse> {
    const prompt = renderPrompt(request);
    const details: CallDetails = { prompt, mode: this.mode };

    let res = await this.post(request, opts.signal, details);
    // At most three adaptations: temperature, then up to two steps down the response-format ladder.
    for (let i = 0; i < 3 && (res.status === 400 || res.status === 422); i++) {
      const next = NEXT_MODE[this.mode];
      if (this.sendTemperature && TEMPERATURE_REJECTION.test(res.body)) {
        this.sendTemperature = false;
      } else if (next && FORMAT_REJECTION.test(res.body)) {
        this.mode = next;
      } else {
        break;
      }
      details.mode = this.mode;
      res = await this.post(request, opts.signal, details);
    }
    details.rawResponse = res.body;
    details.httpStatus = res.status;
    this.throwForStatus(res, details);

    const content = this.messageContent(res.body, details);
    const fields = parseModelOutput(content, details);
    return {
      fields,
      model: this.model,
      prompt,
      rawResponse: res.body,
      meta: { mode: this.mode, httpStatus: res.status, temperatureSent: this.sendTemperature },
    };
  }

  private async post(request: ExtractionRequest, signal: AbortSignal, details: CallDetails): Promise<HttpResult> {
    const userContent = buildUserPrompt(request) + (this.mode === "plain" ? PLAIN_MODE_SUFFIX : "");
    const payload: Record<string, unknown> = {
      model: this.model,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
    };
    if (this.mode === "json_schema") {
      payload["response_format"] = {
        type: "json_schema",
        json_schema: { name: "extraction", strict: true, schema: responseJsonSchema(request) },
      };
    } else if (this.mode === "json_object") {
      payload["response_format"] = { type: "json_object" };
    }
    if (this.sendTemperature) payload["temperature"] = 0;
    try {
      const res = await this.fetchImpl(this.url, {
        method: "POST",
        headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      });
      return { status: res.status, body: await res.text() };
    } catch (err) {
      // An aborted call (timeout or lost ownership) is classified by the caller from the signal.
      if (signal.aborted) throw err;
      throw new TransientError(`LLM request failed: ${err instanceof Error ? err.message : String(err)}`, details);
    }
  }

  private throwForStatus(res: HttpResult, details: CallDetails): void {
    if (res.status >= 200 && res.status < 300) return;
    const msg = `LLM provider returned HTTP ${res.status}: ${snippet(res.body)}`;
    if (res.status === 401 || res.status === 403) {
      throw new PermanentError(`LLM provider rejected the credentials (HTTP ${res.status}).`, details);
    }
    if (res.status === 408 || res.status === 429 || res.status >= 500) throw new TransientError(msg, details);
    throw new PermanentError(msg, details);
  }

  private messageContent(body: string, details: CallDetails): string {
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      throw new TransientError("LLM provider returned a non-JSON body.", details);
    }
    const obj = json as {
      error?: { message?: unknown };
      choices?: { finish_reason?: string; message?: { content?: unknown; refusal?: unknown } }[];
    };
    if (obj.error) {
      const m = typeof obj.error.message === "string" ? obj.error.message : "unknown error";
      throw new TransientError(`LLM provider reported an error: ${snippet(m)}`, details);
    }
    const choice = obj.choices?.[0];
    if (!choice) throw new TransientError("LLM response contained no choices.", details);

    // A refusal or a content filter will not change on retry: fail visibly instead of looping.
    const refusal = choice.message?.refusal;
    if (typeof refusal === "string" && refusal.trim()) {
      throw new PermanentError(`The model declined to process this document: ${snippet(refusal)}`, details);
    }
    if (choice.finish_reason === "content_filter") {
      throw new PermanentError("The provider's content filter blocked this response.", details);
    }

    const content = choice.message?.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((p: { text?: unknown }) => (typeof p.text === "string" ? p.text : "")).join("")
          : content && typeof content === "object"
            ? JSON.stringify(content) // some providers return the parsed object itself
            : "";
    if (choice.finish_reason === "length") {
      throw new TransientError("LLM response was truncated (finish_reason=length).", details);
    }
    if (!text.trim()) throw new TransientError("LLM response had no message content.", details);
    return text;
  }
}
