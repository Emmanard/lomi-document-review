import type {
  ApiError,
  DocumentDetail,
  DocumentListItem,
  DocumentType,
  RetryResponse,
  ReviewRequest,
  UploadResponse,
  ValueView,
} from "@lomi/shared";

/** The API is reached through /api: nginx (Compose) or the Vite dev proxy strips the prefix. */
const BASE = "/api";

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, init);
  } catch {
    throw new ApiRequestError(0, "NETWORK", "Cannot reach the server. Is the API running?");
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const e = body as Partial<ApiError> | null;
    throw new ApiRequestError(res.status, e?.error ?? "ERROR", e?.message ?? `Request failed (HTTP ${res.status})`);
  }
  return body as T;
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const api = {
  listDocuments: () => request<DocumentListItem[]>("/documents"),

  getDocument: (id: string, version?: number) =>
    request<DocumentDetail>(`/documents/${encodeURIComponent(id)}${version ? `?version=${version}` : ""}`),

  uploadDocument: (type: DocumentType, file: File, title?: string) => {
    const form = new FormData();
    form.set("type", type);
    if (title?.trim()) form.set("title", title.trim());
    form.set("file", file);
    return request<UploadResponse>("/documents", { method: "POST", body: form });
  },

  uploadVersion: (id: string, file: File) => {
    const form = new FormData();
    form.set("file", file);
    return request<UploadResponse>(`/documents/${encodeURIComponent(id)}/versions`, { method: "POST", body: form });
  },

  review: (valueId: string, body: ReviewRequest) =>
    request<ValueView>(`/values/${encodeURIComponent(valueId)}/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),

  retry: (id: string) => request<RetryResponse>(`/documents/${encodeURIComponent(id)}/retry`, { method: "POST" }),
};
