import { ConfigurationError, MISSING_API_KEY_MESSAGE } from "./errors.js";
import { OpenAiCompatibleProvider } from "./openai-provider.js";
import type { ExtractionProvider, ProviderSettings } from "./provider.js";

// One instance per settings so the learned response_format mode survives across runs.
const cache = new Map<string, ExtractionProvider>();

/** Builds the production provider, or throws a ConfigurationError (a permanent, visible failure). */
export function createProvider(settings: ProviderSettings): ExtractionProvider {
  if (!settings.apiKey.trim()) throw new ConfigurationError(MISSING_API_KEY_MESSAGE);
  if (!settings.model.trim()) throw new ConfigurationError("LLM_MODEL is not set: extraction is not configured.");
  if (!/^https?:\/\//i.test(settings.baseUrl)) {
    throw new ConfigurationError("LLM_BASE_URL must be an http(s) URL.");
  }
  const key = `${settings.baseUrl}|${settings.model}|${settings.apiKey}`;
  let provider = cache.get(key);
  if (!provider) {
    provider = new OpenAiCompatibleProvider({
      baseUrl: settings.baseUrl,
      model: settings.model,
      apiKey: settings.apiKey,
    });
    cache.set(key, provider);
  }
  return provider;
}
