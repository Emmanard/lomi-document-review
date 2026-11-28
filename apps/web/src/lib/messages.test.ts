import { describe, expect, it } from "vitest";
import { ApiRequestError } from "../api";
import { GENERIC_HINT, GENERIC_TITLE, classifyRunError, describeApiError, describeRunError, shortRunMessage } from "./messages";

const RAW_503 = 'LLM provider returned HTTP 503: [{ "error": { "code": 503, "message": "high demand", "status": "UNAVAILABLE" } } ]';

describe("classifyRunError", () => {
  it.each([
    ["LLM_API_KEY is not set: extraction is not configured.", "not-configured"],
    ["LLM_MODEL is not set: extraction is not configured.", "not-configured"],
    ["LLM_BASE_URL must be an http(s) URL.", "not-configured"],
    ["LLM provider rejected the credentials (HTTP 401).", "provider-rejected"],
    ["LLM provider returned HTTP 404: model not found", "provider-rejected"],
    ["PDF could not be parsed: Invalid PDF structure", "unreadable-pdf"],
    ["PDF contains no extractable text (scanned documents are not supported).", "unreadable-pdf"],
    [RAW_503, "temporary"],
    ["LLM provider returned HTTP 429: slow down", "temporary"],
    ["LLM provider returned HTTP 408: timeout", "temporary"],
    ["LLM call timed out after 45000 ms", "temporary"],
    ["LLM request failed: fetch failed", "temporary"],
    ["Model response was not valid JSON.", "temporary"],
    ["Model response did not match the expected schema (fields: x).", "temporary"],
    ["The model declined to process this document: I can't help with that.", "refused"],
    ["The provider's content filter blocked this response.", "refused"],
    ["lease expired", "interrupted"],
    ["something nobody planned for", "unknown"],
  ])("%s -> %s", (raw, kind) => {
    expect(classifyRunError(raw)).toBe(kind);
  });
});

describe("describeRunError", () => {
  it("returns null when there is no error", () => {
    expect(describeRunError(null, "failed")).toBeNull();
    expect(describeRunError("", "queued")).toBeNull();
  });

  it("temporary provider problem while attempts remain: it will retry automatically", () => {
    for (const status of ["queued", "extracting"] as const) {
      expect(describeRunError(RAW_503, status)).toMatchObject({
        title: "The extraction provider is temporarily unavailable.",
        hint: "We'll retry automatically.",
        technical: RAW_503,
      });
    }
    expect(describeRunError("LLM call timed out after 45000 ms", "queued")?.title).toBe("The extraction provider is temporarily unavailable.");
  });

  it("attempts exhausted: says what to do, never the raw text as the message", () => {
    const m = describeRunError(RAW_503, "failed");
    expect(m).toMatchObject({ title: "Extraction couldn't be completed.", hint: "You can retry when you're ready.", technical: RAW_503 });
    expect(`${m?.title} ${m?.hint}`).not.toContain("503");
  });

  it("missing key or configuration: names the next step without secrets", () => {
    const m = describeRunError("LLM_API_KEY is not set: extraction is not configured.", "failed");
    expect(m?.title).toBe("Extraction isn't configured on this server yet.");
    expect(m?.hint).toMatch(/Ask whoever runs this server/);
    expect(`${m?.title} ${m?.hint}`).not.toMatch(/LLM_API_KEY/);
  });

  it("a provider that rejects the request or credentials is a server setup problem", () => {
    const m = describeRunError("LLM provider rejected the credentials (HTTP 401).", "failed");
    expect(m?.title).toBe("Extraction isn't set up correctly on this server.");
  });

  it("a refusal says retrying is unlikely to help", () => {
    const m = describeRunError("The model declined to process this document: nope", "failed");
    expect(m).toMatchObject({ title: "The model declined to process this document.", technical: "The model declined to process this document: nope" });
    expect(m?.hint).toMatch(/different model or document/);
  });

  it("unreadable PDF", () => {
    expect(describeRunError("PDF could not be parsed: boom", "failed")).toMatchObject({
      title: "We couldn't read this PDF.",
      hint: "Check that it is a text-based PDF (not a scan) and upload it again.",
    });
  });

  it("an interrupted run retries or can be retried", () => {
    expect(describeRunError("lease expired", "queued")).toMatchObject({ title: "The extraction was interrupted.", hint: "We'll retry automatically." });
    expect(describeRunError("lease expired", "failed")?.title).toBe("Extraction couldn't be completed.");
  });

  it("unknown errors: generic message once failed, automatic retry wording while running, raw text kept as technical", () => {
    expect(describeRunError("weird", "failed")).toEqual({ title: GENERIC_TITLE, hint: GENERIC_HINT, technical: "weird" });
    expect(describeRunError("weird", "extracting")).toMatchObject({ title: "The last attempt didn't complete.", technical: "weird" });
  });

  it("gives a one-line title for compact places", () => {
    expect(shortRunMessage(RAW_503, "queued")).toBe("The extraction provider is temporarily unavailable.");
    expect(shortRunMessage(null, "failed")).toBeNull();
  });
});

const api = (status: number, code: string, message: string) => new ApiRequestError(status, code, message);

describe("describeApiError", () => {
  it("network failure", () => {
    expect(describeApiError(api(0, "NETWORK", "Cannot reach the server. Is the API running?"), "upload-document")).toMatchObject({
      title: "We couldn't reach the server.",
      hint: "Check your connection and try again.",
    });
  });

  it("415: not a PDF", () => {
    for (const raw of ["File content is not a PDF", "Only application/pdf uploads are accepted"]) {
      expect(describeApiError(api(415, "INVALID_FILE", raw), "upload-document")).toMatchObject({
        title: "This file isn't a PDF.",
        hint: "Choose a PDF file (.pdf) and try again.",
        technical: raw,
      });
    }
  });

  it("413: too large, with the limit taken from the API's own message", () => {
    const m = describeApiError(api(413, "FILE_TOO_LARGE", "File exceeds the 10 MB limit"), "upload-document");
    expect(m).toMatchObject({ title: "This file is too large.", hint: "The limit is 10 MB. Choose a smaller PDF." });
    // A different limit from the server is reflected, nothing is hardcoded.
    expect(describeApiError(api(413, "FILE_TOO_LARGE", "File exceeds the 25 MB limit"), "upload-version").hint).toContain("25 MB");
    // No number in the message: no invented limit.
    expect(describeApiError(api(413, "FILE_TOO_LARGE", "Payload too large"), "upload-document").hint).toBe("Choose a smaller PDF.");
  });

  it("409: the current version is still being extracted", () => {
    expect(describeApiError(api(409, "EXTRACTION_IN_PROGRESS", "raw"), "upload-version")).toMatchObject({
      title: "The current version is still being extracted.",
      hint: "Wait for it to finish, then upload the new version.",
    });
  });

  it("review actions: version no longer current", () => {
    const m = describeApiError(api(409, "VERSION_NOT_CURRENT", "Only values of the document's current version can be reviewed."), "review");
    expect(m.title).toBe("This value belongs to an older version, so it can't be changed.");
    expect(m.hint).toMatch(/current version/);
  });

  it("review validation and retry refusals say what to do", () => {
    expect(describeApiError(api(400, "VALIDATION_ERROR", "value: A non-empty value is required"), "review")).toMatchObject({
      title: "That change couldn't be saved.",
      hint: "Check the value and try again.",
    });
    expect(describeApiError(api(409, "RETRY_NOT_ALLOWED", "x"), "retry").title).toBe("This extraction can't be retried right now.");
  });

  it("not found, server errors and upload validation", () => {
    expect(describeApiError(api(404, "NOT_FOUND", "Document not found"), "retry").title).toBe("We couldn't find that.");
    expect(describeApiError(api(500, "INTERNAL", "Internal server error"), "review").title).toBe("The server ran into a problem.");
    expect(describeApiError(api(502, "ERROR", "Request failed (HTTP 502)"), "upload-document").title).toBe("The server ran into a problem.");
    expect(describeApiError(api(400, "VALIDATION_ERROR", "type: Invalid option"), "upload-document").title).toBe("The upload wasn't accepted.");
  });

  it("unknown errors get the generic message with the raw text as technical details", () => {
    expect(describeApiError(api(418, "TEAPOT", "I am a teapot"), "review")).toEqual({
      title: GENERIC_TITLE,
      hint: GENERIC_HINT,
      technical: "I am a teapot",
    });
    expect(describeApiError(new Error("boom"), "retry")).toEqual({ title: GENERIC_TITLE, hint: GENERIC_HINT, technical: "boom" });
    expect(describeApiError("plain string", "retry").technical).toBe("plain string");
  });

  it("never surfaces the raw text as the title or hint", () => {
    const raw = "SQL syntax near 'x' at line 3";
    const m = describeApiError(api(500, "INTERNAL", raw), "review");
    expect(`${m.title} ${m.hint}`).not.toContain("SQL");
    expect(m.technical).toBe(raw);
  });
});
