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

type Mode = "json_schema" | "json_object";

interface HttpResult {
  status: number;
  body: string;
}

const FORMAT_REJECTION = /response_format|json_schema|structured|schema|unsupported/i;
const TEMPERATURE_REJECTION = /temperature|sampling/i;
const snippet = (s: string): string => s.replace(/\s+/g, " ").slice(0, 200);

/**
 * OpenAI-compatible chat completions adapter. It sends temperature 0 and tries
 * structured outputs (response_format json_schema) first. If the provider answers
 * 400/422 and names the temperature/sampling parameter, the call is retried once
 * without it; if it names the response format, the call falls back to JSON mode.
 * Both discoveries are remembered. max_tokens is deliberately not set. The model's
 * output is always validated with zod.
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
    // At most two adaptations (temperature and response format), each tried once.
    for (let i = 0; i < 2 && (res.status === 400 || res.status === 422); i++) {
      if (this.sendTemperature && TEMPERATURE_REJECTION.test(res.body)) {
        this.sendTemperature = false;
      } else if (this.mode === "json_schema" && FORMAT_REJECTION.test(res.body)) {
        this.mode = "json_object";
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
    const responseFormat =
      this.mode === "json_schema"
        ? { type: "json_schema", json_schema: { name: "extraction", strict: true, schema: responseJsonSchema(request) } }
        : { type: "json_object" };
    const payload: Record<string, unknown> = {
      model: this.model,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: buildUserPrompt(request) },
      ],
      response_format: responseFormat,
    };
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
      choices?: { finish_reason?: string; message?: { content?: unknown } }[];
    };
    if (obj.error) {
      const m = typeof obj.error.message === "string" ? obj.error.message : "unknown error";
      throw new TransientError(`LLM provider reported an error: ${snippet(m)}`, details);
    }
    const choice = obj.choices?.[0];
    const content = choice?.message?.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((p: { text?: unknown }) => (typeof p.text === "string" ? p.text : "")).join("")
          : "";
    if (choice?.finish_reason === "length") {
      throw new TransientError("LLM response was truncated (finish_reason=length).", details);
    }
    if (!text.trim()) throw new TransientError("LLM response had no message content.", details);
    return text;
  }
}
