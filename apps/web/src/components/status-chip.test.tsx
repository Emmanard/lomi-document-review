import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RunStatus } from "@lomi/shared";
import { doc } from "../lib/fixtures";
import { Card } from "./DocumentList";
import { StatusChip } from "./StatusChip";

const STATUSES: [RunStatus, string][] = [
  ["queued", "Queued"],
  ["extracting", "Extracting"],
  ["extracted", "Extracted"],
  ["failed", "Failed"],
];

describe("StatusChip", () => {
  it.each(STATUSES)("%s is shown with the text label %s", (status, label) => {
    expect(renderToStaticMarkup(<StatusChip status={status} />)).toContain(`>${label}<`);
  });

  it("only the extracting chip has a spinner", () => {
    for (const [status] of STATUSES) {
      expect(renderToStaticMarkup(<StatusChip status={status} />).includes("animate-spin")).toBe(status === "extracting");
    }
  });

  it("Extracted uses the existing muted green tokens; Failed the red ones", () => {
    expect(renderToStaticMarkup(<StatusChip status="extracted" />)).toMatch(/bg-ok-bg[^"]*text-ok-ink/);
    expect(renderToStaticMarkup(<StatusChip status="failed" />)).toMatch(/bg-bad-bg[^"]*text-bad-ink/);
  });
});

describe("document list card", () => {
  it.each(STATUSES)("always shows the status chip, including for %s", (status, label) => {
    const html = renderToStaticMarkup(<Card d={doc({ status })} />);
    expect(html).toContain(`>${label}<`);
  });

  it("still shows the version and the review progress next to the chip", () => {
    const html = renderToStaticMarkup(
      <Card d={doc({ status: "extracted", currentVersion: 2, progress: { pending: 2, approved: 0, corrected: 0, carriedOver: 3, total: 5 } })} />,
    );
    expect(html).toContain(">Extracted<");
    expect(html).toContain("version 2");
    expect(html).toContain("2 to review, 3 carried over");
  });

  it("keeps the failed text and the plain-language error", () => {
    const html = renderToStaticMarkup(<Card d={doc({ status: "failed", lastError: "LLM_API_KEY is not set: extraction is not configured." })} />);
    expect(html).toContain(">Failed<");
    expect(html).toContain("Open to retry");
    expect(html).toContain("Extraction isn&#x27;t configured on this server yet.");
  });
});
