import { initAuth, signToken } from "@ph/platform";

// Integration tests run through `stack.mjs --slot 1 exec`, which provides the slot's URLs and secrets.
const need = (name: string): string => {
  const value = process.env[name];
  if (value === undefined) throw new Error(`${name} is not set: run through stack.mjs exec`);
  return value;
};

export const urls = { registration: need("REGISTRATION_URL") };

initAuth(need("JWT_SECRET"));
export const controllerToken = (): string => signToken({ sub: "test-controller", role: "controller" });

export interface Reply {
  status: number;
  body: any; // test helper: each test asserts the shape it expects
  headers: Headers;
}

export async function http(method: string, url: string, options: { token?: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.token !== undefined) headers["authorization"] = `Bearer ${options.token}`;
  const res = await fetch(url, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body, headers: res.headers };
}

export async function waitFor<T>(fn: () => Promise<T | undefined | false>, timeoutMs = 30_000, stepMs = 100): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (performance.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

export async function resetRegistration(): Promise<void> {
  const token = controllerToken();
  await http("PUT", `${urls.registration}/control/faults`, { token, body: {} });
  await resetWithRetry(urls.registration, token);
}

/** The shared broker is busy with other agents, so the queue purge inside /control/reset can time out: ask again. */
export async function resetWithRetry(base: string, token: string): Promise<void> {
  let status = 0;
  for (let i = 0; i < 4 && status !== 200; i += 1) status = (await http("POST", `${base}/control/reset`, { token, timeoutMs: 60_000 })).status;
  if (status !== 200) throw new Error(`reset of ${base} gave ${status}`);
}
