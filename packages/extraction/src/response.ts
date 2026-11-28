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

/** Reasoning models sometimes prepend <think>...</think>; its text may contain braces. */
function stripThinking(content: string): string {
  return content.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, "");
}

/** Returns the balanced {...} object text starting at `start`, respecting strings, or null. */
function balancedObject(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text.charAt(i);
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

const MAX_CANDIDATES = 20;

const hasFields = (v: unknown): boolean =>
  typeof v === "object" && v !== null && Array.isArray((v as { fields?: unknown }).fields);

/**
 * Finds the JSON the model produced even when it did not follow "JSON only": the whole content,
 * a fenced block anywhere in it, or the first balanced object inside surrounding prose. An object
 * with a `fields` array is preferred. The result is only a candidate: zod validates it afterwards.
 */
export function extractJson(content: string): unknown {
  const text = stripThinking(content).trim();
  const candidates: string[] = [text];
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) if (m[1]) candidates.push(m[1].trim());
  let starts = 0;
  for (let i = text.indexOf("{"); i !== -1 && starts < MAX_CANDIDATES; i = text.indexOf("{", i + 1), starts++) {
    const obj = balancedObject(text, i);
    if (obj) candidates.push(obj);
  }

  let firstParsed: { value: unknown } | null = null;
  for (const c of candidates) {
    try {
      const value: unknown = JSON.parse(c);
      if (hasFields(value)) return value;
      if (!firstParsed && typeof value === "object" && value !== null) firstParsed = { value };
    } catch {
      // not JSON; try the next candidate
    }
  }
  if (firstParsed) return firstParsed.value;
  throw new SyntaxError("no JSON object found");
}

/**
 * Parses and validates the model's message content. A response that is not valid
 * JSON or does not match the schema fails the whole run as a transient error.
 */
export function parseModelOutput(content: string, details: CallDetails = {}): RawFieldResult[] {
  let json: unknown;
  try {
    json = extractJson(content);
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
