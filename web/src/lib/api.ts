import { browserNowMs } from "./clock";
import type { LoginRequest, LoginResponse, LookupRequest, LookupResponse, MyStatus, VerifyResponse } from "./types";
export type { MyStatus, TimelineItem } from "./types";

export type Service = "registration" | "lookup" | "payments" | "scoring" | "notifications" | "allocation" | "admitcard";

/** Parsed error envelope: `{ error: { code, message, traceId } }`, or a network or proxy failure. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly traceId: string;
  constructor(status: number, code: string, message: string, traceId: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.traceId = traceId;
  }
  /** One plain sentence for the heading of an error panel. */
  get title(): string {
    if (this.status === 0) return "The server could not be reached.";
    if (this.status === 401) return "Your session has ended.";
    if (this.status === 404) return "Not found.";
    if (this.status === 429) return "Too many attempts.";
    if (this.status >= 500) return "The server had a problem.";
    return "The request was not accepted.";
  }
  get detail(): string {
    if (this.status === 0) return "Check your connection, then try again. Nothing was changed.";
    if (this.status === 429) return "Wait a minute before the next attempt.";
    if (this.status >= 500) return "This is not caused by anything you entered. Try again in a moment.";
    return this.message || "The server refused the request.";
  }
}

let unauthorizedHandler: (() => void) | null = null;
let tokenReader: () => string | null = () => null;
export function configureApi(opts: { getToken: () => string | null; onUnauthorized: () => void }): void {
  tokenReader = opts.getToken;
  unauthorizedHandler = opts.onUnauthorized;
}

export function newTraceId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID().replaceAll("-", "");
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT";
  body?: unknown;
  /** Attach the bearer token when one exists (default true). */
  auth?: boolean;
  signal?: AbortSignal | undefined;
  /** A 401 here is an answer ("wrong credentials"), not an ended session. */
  keepSessionOn401?: boolean;
}

export interface ApiResult<T> {
  data: T;
  traceId: string;
  /** Server time from the Date header, in ms since epoch, or null when absent. */
  serverTime: number | null;
}

let serverOffsetMs: number | null = null;

/** The server's current time in ms (from the last response's Date header), or null before any answer. */
export function serverNowMs(): number | null {
  return serverOffsetMs === null ? null : browserNowMs() + serverOffsetMs;
}

export async function requestMeta<T>(service: Service, path: string, opts: RequestOptions = {}): Promise<ApiResult<T>> {
  const sentTrace = newTraceId();
  const headers: Record<string, string> = { accept: "application/json", "x-trace-id": sentTrace };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const token = opts.auth === false ? null : tokenReader();
  if (token) headers["authorization"] = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(`/api/${service}${path}`, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body === undefined ? null : JSON.stringify(opts.body),
      signal: opts.signal ?? null,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "NETWORK", "", sentTrace);
  }

  const traceId = res.headers.get("x-trace-id") ?? sentTrace;
  const text = await res.text();
  let json: unknown = undefined;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }

  if (!res.ok) {
    const env = (json as { error?: { code?: string; message?: string; traceId?: string } } | undefined)?.error;
    if (res.status === 401 && !opts.keepSessionOn401 && token) unauthorizedHandler?.();
    throw new ApiError(
      res.status,
      env?.code ?? (res.status >= 500 ? "UPSTREAM" : "ERROR"),
      env?.message ?? "",
      env?.traceId ?? traceId,
    );
  }
  if (json === undefined && res.status !== 204) {
    throw new ApiError(res.status, "BAD_RESPONSE", "The server sent an answer this page cannot read.", traceId);
  }
  const dateHeader = res.headers.get("date");
  const parsed = dateHeader ? Date.parse(dateHeader) : NaN;
  if (!Number.isNaN(parsed)) serverOffsetMs = parsed - browserNowMs();
  return { data: json as T, traceId, serverTime: Number.isNaN(parsed) ? null : parsed };
}

export async function request<T>(service: Service, path: string, opts?: RequestOptions): Promise<T> {
  return (await requestMeta<T>(service, path, opts)).data;
}

/* ---------- typed helpers (shapes come from @ph/contracts, types only) ---------- */

export const api = {
  login: (body: LoginRequest) =>
    request<LoginResponse>("registration", "/auth/login", { method: "POST", body, auth: false, keepSessionOn401: true }),
  lookupResult: (body: LookupRequest, signal?: AbortSignal) =>
    request<LookupResponse>("lookup", "/public/results/lookup", { method: "POST", body, auth: false, signal }),
  verify: (token: string, signal?: AbortSignal) =>
    request<VerifyResponse>("lookup", `/public/verify/${encodeURIComponent(token)}`, { auth: false, signal }),
  myStatus: (signal?: AbortSignal) => request<MyStatus>("lookup", "/me/status", { signal }),
};
