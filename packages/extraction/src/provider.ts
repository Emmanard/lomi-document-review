import type { DocumentType, FieldSpec } from "@lomi/shared";

/** One field as reported by the model, before any validation. */
export interface RawFieldResult {
  field: string;
  raw_value: string | null;
  normalized_value: string | null;
  evidence: string | null;
  not_found_reason: string | null;
}

export interface ExtractionRequest {
  documentType: DocumentType;
  fields: FieldSpec[];
  text: string;
}

export interface ExtractionResponse {
  fields: RawFieldResult[];
  model: string;
  prompt: string;
  rawResponse: string;
  /** Transport details for logging; absent for test providers. */
  meta?: { mode: string; httpStatus: number; temperatureSent: boolean };
}

export interface ExtractionProvider {
  readonly model: string;
  /** Throws PermanentError or TransientError; honours the abort signal. */
  extract(request: ExtractionRequest, opts: { signal: AbortSignal }): Promise<ExtractionResponse>;
}

export interface ProviderSettings {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
}
