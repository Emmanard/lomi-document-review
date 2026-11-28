import type { ExtractionRequest } from "./provider.js";

export const SYSTEM_PROMPT = `You extract structured fields from the text of one document.

Rules:
- Use ONLY the supplied document text. Never guess, infer, calculate, or use outside knowledge.
- For each requested field return an object with: field, raw_value, normalized_value, evidence, not_found_reason.
- evidence: copy the SHORTEST single line or sentence fragment of the document that contains both the field's label and its value, CHARACTER FOR CHARACTER (same case, punctuation and spacing). Include the label when the text has one, for example "Due Date: 2024-01-31", not just "2024-01-31". Never quote a whole clause, sentence group or paragraph. If the value has no label, quote the shortest fragment that makes the value unambiguous.
- raw_value: the value exactly as written in the document. It MUST be a substring of evidence.
- normalized_value: the raw value converted to the format required for the field's type (see below).
- If a field is not stated in the text, set raw_value, normalized_value and evidence to null and give a short reason in not_found_reason. Otherwise not_found_reason is null.
- When several figures could match, choose the one that matches the field name exactly (for example a final total, not a subtotal).
- Return exactly one entry per requested field and nothing else.
- Output a single JSON object of the form {"fields": [ ... ]} and no other text.

Normalized formats by field type:
- string: trimmed, runs of whitespace collapsed to one space
- date: YYYY-MM-DD
- money: digits with exactly two decimals, no currency symbol, no thousands separators (for example 1234.50)
- number: digits only (for example 12)
- percent: the number without the % sign (for example 3.5)`;

export function buildUserPrompt(req: ExtractionRequest): string {
  const fields = req.fields.map((f) => `- ${f.field} (${f.type})`).join("\n");
  return `Document type: ${req.documentType}

Fields to extract:
${fields}

<document>
${req.text}
</document>`;
}

/** JSON schema for providers that support structured outputs. Always re-validated with zod afterwards. */
export function responseJsonSchema(req: ExtractionRequest): Record<string, unknown> {
  const nullableString = { type: ["string", "null"] };
  return {
    type: "object",
    additionalProperties: false,
    required: ["fields"],
    properties: {
      fields: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["field", "raw_value", "normalized_value", "evidence", "not_found_reason"],
          properties: {
            field: { type: "string", enum: req.fields.map((f) => f.field) },
            raw_value: nullableString,
            normalized_value: nullableString,
            evidence: nullableString,
            not_found_reason: nullableString,
          },
        },
      },
    },
  };
}

/** The prompt as stored in llm_calls, for debugging. */
export function renderPrompt(req: ExtractionRequest): string {
  return `[system]\n${SYSTEM_PROMPT}\n\n[user]\n${buildUserPrompt(req)}`;
}
