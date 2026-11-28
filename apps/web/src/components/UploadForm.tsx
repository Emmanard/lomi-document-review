import { useRef, useState } from "react";
import type { DocumentType } from "@lomi/shared";
import { api } from "../api";
import { describeApiError, type UserMessage } from "../lib/messages";
import { DOCUMENT_TYPES } from "../types";
import { BTN_PRIMARY, BTN_QUIET, EYEBROW, INPUT, LABEL } from "../ui";
import { ErrorMessage } from "./ErrorMessage";

const TYPE_LABEL: Record<DocumentType, string> = {
  invoice: "Invoice",
  lease: "Lease",
  market_report: "Market report",
};

export function UploadForm({ onUploaded }: { onUploaded: (documentId: string) => void }) {
  const [type, setType] = useState<DocumentType>("invoice");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UserMessage | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setError({ title: "Choose a PDF file first." });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.uploadDocument(type, file, title);
      setTitle("");
      setFileName(null);
      if (fileRef.current) fileRef.current.value = "";
      onUploaded(res.documentId);
    } catch (err) {
      setError(describeApiError(err, "upload-document"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="upload-heading">
      <span className={EYEBROW}>Upload</span>
      <h2 id="upload-heading" className="mt-3 text-2xl font-semibold tracking-tight">
        Add a document
      </h2>
      <form
        onSubmit={(e) => void submit(e)}
        className="mt-4 rounded-card border-2 border-dashed border-ink/20 bg-surface/70 p-5 sm:p-6"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="upload-type" className={LABEL}>
              Type
            </label>
            <select id="upload-type" value={type} onChange={(e) => setType(e.target.value as DocumentType)} className={INPUT}>
              {DOCUMENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABEL[t]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="upload-title" className={LABEL}>
              Title (optional)
            </label>
            <input id="upload-title" value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT} />
          </div>
          <div className="sm:col-span-2">
            <span className={LABEL}>PDF file</span>
            <div className="flex flex-wrap items-center gap-3">
              <label className={`file-pick cursor-pointer ${BTN_QUIET}`}>
                Choose PDF
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="sr-only"
                  onChange={(e) => setFileName(e.target.files?.[0]?.name ?? null)}
                />
              </label>
              <span className="min-w-0 break-all text-sm text-muted" aria-live="polite">
                {fileName ?? "No file chosen"}
              </span>
            </div>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button disabled={busy} className={BTN_PRIMARY}>
            {busy ? "Uploading..." : "Upload"}
          </button>
          {error ? <ErrorMessage role="alert" message={error} className="break-words text-sm text-bad-ink" /> : null}
        </div>
      </form>
    </section>
  );
}
