import { useRef, useState } from "react";
import type { DocumentType } from "@lomi/shared";
import { api, errorText } from "../api";
import { DOCUMENT_TYPES } from "../types";

const TYPE_LABEL: Record<DocumentType, string> = {
  invoice: "Invoice",
  lease: "Lease",
  market_report: "Market report",
};

export function UploadForm({ onUploaded }: { onUploaded: (documentId: string) => void }) {
  const [type, setType] = useState<DocumentType>("invoice");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setError("Choose a PDF file first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.uploadDocument(type, file, title);
      setTitle("");
      if (fileRef.current) fileRef.current.value = "";
      onUploaded(res.documentId);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="mb-3 text-sm font-semibold text-slate-700">Upload a document</h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block text-slate-600">Type</span>
          <select value={type} onChange={(e) => setType(e.target.value as DocumentType)} className="rounded border border-slate-300 bg-white px-2 py-1.5">
            {DOCUMENT_TYPES.map((t) => (
              <option key={t} value={t}>{TYPE_LABEL[t]}</option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-slate-600">Title (optional)</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} className="w-56 rounded border border-slate-300 px-2 py-1.5" />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-slate-600">PDF file</span>
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" className="text-sm" />
        </label>
        <button disabled={busy} className="rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
          {busy ? "Uploading..." : "Upload"}
        </button>
      </div>
      {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : null}
    </form>
  );
}
