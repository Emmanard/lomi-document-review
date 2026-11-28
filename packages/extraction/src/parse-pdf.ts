import { extractText, getDocumentProxy } from "unpdf";
import { PermanentError } from "./errors.js";

/**
 * Extracts the text of a PDF with unpdf. Deterministic for a given file, so a
 * failure is permanent. Line endings are normalized to \n.
 */
export async function parsePdfText(pdf: Uint8Array): Promise<string> {
  let text: string;
  try {
    // pdf.js may detach the buffer it is given, so hand it a copy.
    const doc = await getDocumentProxy(new Uint8Array(pdf));
    ({ text } = await extractText(doc, { mergePages: true }));
  } catch (err) {
    throw new PermanentError(`PDF could not be parsed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const normalized = text.replace(/\r\n?/g, "\n");
  if (normalized.trim().length === 0) {
    throw new PermanentError("PDF contains no extractable text (scanned documents are not supported).");
  }
  return normalized;
}
