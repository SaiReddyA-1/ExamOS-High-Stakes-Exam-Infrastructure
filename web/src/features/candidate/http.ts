import { ApiError, newTraceId, type Service } from "../../lib/api";

export interface SendOptions {
  method?: "GET" | "POST" | "PUT";
  token: string | null;
  /** A ready body (raw bytes, string). JSON callers pass `json` instead. */
  body?: BodyInit;
  json?: unknown;
  contentType?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal | undefined;
}

async function failure(res: Response, sent: string): Promise<ApiError> {
  const traceId = res.headers.get("x-trace-id") ?? sent;
  let env: { code?: string; message?: string; traceId?: string } | undefined;
  try {
    env = (JSON.parse(await res.text()) as { error?: typeof env }).error;
  } catch {
    env = undefined;
  }
  return new ApiError(res.status, env?.code ?? (res.status >= 500 ? "UPSTREAM" : "ERROR"), env?.message ?? "", env?.traceId ?? traceId);
}

async function raw(service: Service, path: string, o: SendOptions): Promise<{ res: Response; sent: string }> {
  const sent = newTraceId();
  const headers: Record<string, string> = { "x-trace-id": sent, ...o.headers };
  if (o.token) headers["authorization"] = `Bearer ${o.token}`;
  let body: BodyInit | null = o.body ?? null;
  if (o.json !== undefined) {
    body = JSON.stringify(o.json);
    headers["content-type"] = "application/json";
  } else if (o.contentType) headers["content-type"] = o.contentType;
  try {
    const res = await fetch(`/api/${service}${path}`, { method: o.method ?? "GET", headers, body, signal: o.signal ?? null });
    return { res, sent };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "NETWORK", "", sent);
  }
}

/** JSON in, JSON out, for the few calls the shared client cannot make (custom headers, raw bodies). */
export async function sendJson<T>(service: Service, path: string, o: SendOptions): Promise<T> {
  const { res, sent } = await raw(service, path, { ...o, headers: { accept: "application/json", ...o.headers } });
  if (!res.ok) throw await failure(res, sent);
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(res.status, "BAD_RESPONSE", "The server sent an answer this page cannot read.", sent);
  }
}

/** A file download held in memory so the bearer token is never put in a URL. */
export async function sendBlob(service: Service, path: string, o: SendOptions): Promise<Blob> {
  const { res, sent } = await raw(service, path, o);
  if (!res.ok) throw await failure(res, sent);
  return res.blob();
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** PUT raw bytes with upload progress (fetch has no upload progress events). */
export function putWithProgress<T>(
  service: Service,
  path: string,
  file: Blob,
  token: string | null,
  onProgress: (fraction: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const sent = newTraceId();
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/api/${service}${path}`);
    xhr.setRequestHeader("x-trace-id", sent);
    xhr.setRequestHeader("accept", "application/json");
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    if (token) xhr.setRequestHeader("authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiError(0, "NETWORK", "", sent));
    xhr.onload = () => {
      const trace = xhr.getResponseHeader("x-trace-id") ?? sent;
      let json: unknown;
      try {
        json = JSON.parse(xhr.responseText);
      } catch {
        json = undefined;
      }
      if (xhr.status >= 200 && xhr.status < 300 && json !== undefined) return resolve(json as T);
      const env = (json as { error?: { code?: string; message?: string; traceId?: string } } | undefined)?.error;
      reject(new ApiError(xhr.status, env?.code ?? (xhr.status >= 500 ? "UPSTREAM" : "ERROR"), env?.message ?? "", env?.traceId ?? trace));
    };
    xhr.send(file);
  });
}
