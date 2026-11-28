import { z } from "zod";
import { TransientError, type CallDetails } from "./errors.js";
import type { RawFieldResult } from "./provider.js";

const optionalText = z.string().nullish().transform((v) => v ?? null);

const outputSchema = z.object({
  fields: z.array(
    z.object({
      field: z.string(),
      raw_value: optionalText,
      normalized_value: optionalText,
      evidence: optionalText,
      not_found_reason: optionalText,
    }),
  ),
});

/** Removes a ```json fence some providers add in JSON mode. */
function stripFence(content: string): string {
  const m = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(content);
  return m?.[1] ?? content;
}

/**
 * Parses and validates the model's message content. A response that is not valid
 * JSON or does not match the schema fails the whole run as a transient error.
 */
export function parseModelOutput(content: string, details: CallDetails = {}): RawFieldResult[] {
  let json: unknown;
  try {
    json = JSON.parse(stripFence(content));
  } catch {
    throw new TransientError("Model response was not valid JSON.", details);
  }
  const parsed = outputSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue ? `${issue.path.join(".") || "root"}: ${issue.message}` : "unknown";
    throw new TransientError(`Model response did not match the expected schema (${where}).`, details);
  }
  return parsed.data.fields;
}
