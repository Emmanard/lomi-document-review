import type { ExtractionProvider, ExtractionRequest, ExtractionResponse, RawFieldResult } from "../provider.js";

export type FakeHandler = (
  request: ExtractionRequest,
  opts: { signal: AbortSignal },
) => RawFieldResult[] | Promise<RawFieldResult[]>;

/** Test-only provider. Never wired into production code paths. */
export class FakeProvider implements ExtractionProvider {
  readonly model = "fake-model";
  readonly calls: ExtractionRequest[] = [];

  constructor(private handler: FakeHandler) {}

  setHandler(handler: FakeHandler): void {
    this.handler = handler;
  }

  async extract(request: ExtractionRequest, opts: { signal: AbortSignal }): Promise<ExtractionResponse> {
    this.calls.push(request);
    const fields = await this.handler(request, opts);
    return { fields, model: this.model, prompt: "fake prompt", rawResponse: JSON.stringify({ fields }) };
  }
}

/** A promise that can be resolved from outside, for pausing a fake mid-call. */
export function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Builds a complete, found result for every requested field from a value map. */
export function foundFields(request: ExtractionRequest, values: Record<string, string>): RawFieldResult[] {
  return request.fields.map((f) => {
    const v = values[f.field];
    return v === undefined
      ? { field: f.field, raw_value: null, normalized_value: null, evidence: null, not_found_reason: "not in text" }
      : { field: f.field, raw_value: v, normalized_value: v, evidence: `${f.field}: ${v}`, not_found_reason: null };
  });
}
