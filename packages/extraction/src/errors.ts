/** Debug context a failing provider call can attach so it is still recorded in llm_calls. */
export interface CallDetails {
  prompt?: string;
  rawResponse?: string;
  /** Response mode used for the call ("json_schema" or "json_object"). */
  mode?: string;
  /** HTTP status of the last provider response, when there was one. */
  httpStatus?: number;
}

/** Retrying cannot help (missing key, auth failure, unparseable PDF). The run fails immediately. */
export class PermanentError extends Error {
  readonly details: CallDetails;
  constructor(message: string, details: CallDetails = {}) {
    super(message);
    this.name = "PermanentError";
    this.details = details;
  }
}

/** Retrying may help (timeout, network, 429, 5xx, invalid model output). */
export class TransientError extends Error {
  readonly details: CallDetails;
  constructor(message: string, details: CallDetails = {}) {
    super(message);
    this.name = "TransientError";
    this.details = details;
  }
}

export class ConfigurationError extends PermanentError {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

/** Stored as last_error when a run fails for lack of an API key; the worker matches on it at boot. */
export const MISSING_API_KEY_MESSAGE = "LLM_API_KEY is not set: extraction is not configured.";
