import type { DocumentType } from "@lomi/shared";

/**
 * Runtime list of document types for the upload form. @lomi/shared is imported for types
 * only in the web app (its root bundle must stay free of server code), so the list is
 * repeated here; the check below fails to compile if a type is added to the shared enum.
 */
export const DOCUMENT_TYPES = ["invoice", "lease", "market_report"] as const satisfies readonly DocumentType[];

type Missing = Exclude<DocumentType, (typeof DOCUMENT_TYPES)[number]>;
export const allTypesListed: [Missing] extends [never] ? true : never = true;
