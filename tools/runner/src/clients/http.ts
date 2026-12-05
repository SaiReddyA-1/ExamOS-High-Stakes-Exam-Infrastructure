// Minimal JSON HTTP client on fetch. Distinguishes "could not reach the component"
// (UnreachableError) from "it answered with an error status" (HttpStatusError), because
// an unreachable service makes an invariant NA, while a wrong answer can make it FAIL.

export interface HttpResponse<T> { status: number; body: T; headers: Headers }

export interface RequestOptions {
  token?: string | null;     // null sends no Authorization header
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  rawBody?: Buffer;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export class UnreachableError extends Error {
  override name = "UnreachableError";
  constructor(readonly target: string, readonly reason: string) {
    super(`${target} unreachable: ${reason}`);
  }
}

export class HttpStatusError extends Error {
  override name = "HttpStatusError";
  constructor(readonly target: string, readonly status: number, readonly body: unknown) {
    super(`${target} answered ${status}: ${JSON.stringify(body).slice(0, 300)}`);
  }
}

export interface HttpClient {
  name: string;
  baseUrl: string;
  request<T = unknown>(method: string, path: string, opts?: RequestOptions): Promise<HttpResponse<T>>;
  get<T = unknown>(path: string, opts?: RequestOptions): Promise<T>;
  post<T = unknown>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  put<T = unknown>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
}

function buildUrl(baseUrl: string, path: string, query: RequestOptions["query"]): string {
  const u = new URL(path.replace(/^\//, ""), baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  return u.toString();
}

function reasonOf(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") return "timeout";
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    return cause?.code ?? cause?.message ?? err.message;
  }
  return String(err);
}

async function parseBody(res: Response): Promise<unknown> {
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("application/json")) return res.json();
  if (type.startsWith("text/")) return res.text();
  return Buffer.from(await res.arrayBuffer());
}

export function createHttpClient(name: string, baseUrl: string, defaults: { token: string | null; timeoutMs: number }): HttpClient {
  async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<HttpResponse<T>> {
    const token = opts.token === undefined ? defaults.token : opts.token;
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (token) headers.authorization = `Bearer ${token}`;
    let body: Uint8Array | string | undefined;
    if (opts.rawBody) body = new Uint8Array(opts.rawBody);
    else if (opts.body !== undefined) { body = JSON.stringify(opts.body); headers["content-type"] = "application/json"; }
    let res: Response;
    try {
      res = await fetch(buildUrl(baseUrl, path, opts.query), { method, headers, body, signal: AbortSignal.timeout(opts.timeoutMs ?? defaults.timeoutMs) });
    } catch (err) {
      throw new UnreachableError(name, reasonOf(err));
    }
    return { status: res.status, body: (await parseBody(res)) as T, headers: res.headers };
  }

  async function ok<T>(method: string, path: string, opts?: RequestOptions): Promise<T> {
    const res = await request<T>(method, path, opts);
    if (res.status < 200 || res.status >= 300) throw new HttpStatusError(`${name} ${method} ${path}`, res.status, res.body);
    return res.body;
  }

  return {
    name,
    baseUrl,
    request,
    get: (path, opts) => ok("GET", path, opts),
    post: (path, body, opts) => ok("POST", path, { ...opts, body }),
    put: (path, body, opts) => ok("PUT", path, { ...opts, body }),
  };
}

// Follows nextCursor until it is null. Export endpoints allow at most 5,000 per page.
export async function fetchAllPages<T>(client: HttpClient, path: string, query: RequestOptions["query"] = {}, limit = 5000): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 100_000; page++) {
    const res: { items: T[]; nextCursor: string | null } = await client.get(path, { query: { ...query, limit, cursor } });
    items.push(...res.items);
    if (!res.nextCursor) return items;
    cursor = res.nextCursor;
  }
  throw new Error(`${client.name} ${path}: more than 100,000 pages`);
}
