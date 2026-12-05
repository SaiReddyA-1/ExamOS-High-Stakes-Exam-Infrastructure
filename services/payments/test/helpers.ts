import { createHmac, randomUUID } from "node:crypto";
import { initAuth, signToken } from "@ph/platform";

// Integration tests run through `stack.mjs --slot 1 exec`, which provides the slot's URLs and secrets.
const need = (name: string): string => {
  const value = process.env[name];
  if (value === undefined) throw new Error(`${name} is not set: run through stack.mjs exec`);
  return value;
};

export const urls = {
  registration: need("REGISTRATION_URL"),
  payments: need("PAYMENTS_URL"),
  gateway: need("SIM_GATEWAY_URL"),
};

initAuth(need("JWT_SECRET"));
export const controllerToken = (): string => signToken({ sub: "test-controller", role: "controller" });
export const candidateToken = (candidateId: string): string => signToken({ sub: candidateId, role: "candidate" });

export interface Reply {
  status: number;
  body: any; // eslint-free test helper: the shape is asserted by each test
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

export async function resetAll(): Promise<void> {
  const token = controllerToken();
  for (const base of [urls.registration, urls.payments]) {
    await http("PUT", `${base}/control/faults`, { token, body: {} });
    await resetWithRetry(base, token);
  }
  const g = await http("POST", `${urls.gateway}/control/reset`, { token, body: { seed: 1 } });
  if (g.status !== 200) throw new Error(`reset of the gateway gave ${g.status}`);
  await http("POST", `${urls.payments}/control/clock`, { token, body: { reset: true } });
}

export const gatewayFaults = (faults: Record<string, unknown>): Promise<Reply> =>
  http("PUT", `${urls.gateway}/control/faults`, { token: controllerToken(), body: faults });

export const advanceClock = (ms: number): Promise<Reply> =>
  http("POST", `${urls.payments}/control/clock`, { token: controllerToken(), body: { advanceMs: ms } });

export interface LedgerItem { seq: number; kind: string; attemptRef: string; orderRef: string; gatewayTxnId: string | null; refundOf: string | null; amountPaise: number; status: string }
export async function gatewayLedger(): Promise<LedgerItem[]> {
  return (await http("GET", `${urls.gateway}/control/ledger`, { token: controllerToken() })).body.items as LedgerItem[];
}
export const settledCharges = (items: LedgerItem[]): LedgerItem[] =>
  items.filter((i) => i.kind === "charge" && i.status === "succeeded" && !items.some((r) => r.kind === "refund" && r.refundOf === i.gatewayTxnId));

/** Applies as a new candidate and waits until payments has created the exam fee order. */
export async function applyAndGetOrder(overrides: Record<string, unknown> = {}): Promise<{ candidateId: string; token: string; orderId: string }> {
  const res = await http("POST", `${urls.registration}/applications`, {
    headers: { "idempotency-key": `test-${randomUUID()}` },
    body: {
      name: "Test Applicant", dob: "1995-04-12", phone: "9000012345", whatsappOptIn: true,
      districtPrefs: ["District 01", "District 02", "District 03"], needs: { groundFloor: false, scribe: false },
      postPrefs: ["P01"], feeCategory: "general", ...overrides,
    },
  });
  if (res.status !== 201) throw new Error(`apply gave ${res.status}: ${JSON.stringify(res.body)}`);
  const { candidateId, token } = res.body as { candidateId: string; token: string };
  const orderId = await waitFor(async () => {
    const orders = await http("GET", `${urls.payments}/me/orders`, { token });
    return (orders.body.orders as { orderId: string }[] | undefined)?.[0]?.orderId;
  });
  return { candidateId, token, orderId };
}

export const pay = (token: string, orderId: string): Promise<Reply> => http("POST", `${urls.payments}/orders/${orderId}/pay`, { token });
export const getOrder = (token: string, orderId: string): Promise<Reply> => http("GET", `${urls.payments}/orders/${orderId}`, { token });

export const summary = async (): Promise<any> => (await http("GET", `${urls.payments}/admin/summary`, { token: controllerToken() })).body;

// ---- restarting the payments process (crash point tests) ----
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const STACK = join(ROOT, "tools", "scripts", "stack.mjs");
// The slot comes from `stack.mjs exec` (SLOT), so the restart hits the same slot the suite runs on.
const SLOT = process.env.SLOT ?? "1";

export async function restartPayments(): Promise<void> {
  spawnSync(process.execPath, [STACK, "--slot", SLOT, "kill", "payments", "api"], { stdio: "ignore" });
  const logDir = join(ROOT, "..", "..", ".tmp", "p1ab-logs");
  mkdirSync(logDir, { recursive: true });
  const fd = openSync(join(logDir, "payments-api-restart.log"), "a");
  spawn(process.execPath, [STACK, "--slot", SLOT, "run", "payments", "api"], { detached: true, stdio: ["ignore", fd, fd] }).unref();
  closeSync(fd);
  await waitFor(async () => {
    try {
      return (await http("GET", `${urls.payments}/health`, { timeoutMs: 2000 })).status === 200;
    } catch {
      return false;
    }
  }, 60_000, 500);
}

export function signedCallback(body: Record<string, unknown>, secret = "dev-only-gateway-secret"): { raw: string; signature: string } {
  const raw = JSON.stringify(body);
  return { raw, signature: createHmac("sha256", secret).update(raw).digest("hex") };
}

export async function postCallback(raw: string, signature: string | undefined): Promise<Reply> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (signature !== undefined) headers["x-gateway-signature"] = signature;
  const res = await fetch(`${urls.payments}/gateway/callback`, { method: "POST", headers, body: raw });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}

/** The shared broker is busy with other agents, so the queue purge inside /control/reset can time out: ask again. */
async function resetWithRetry(base: string, token: string): Promise<void> {
  let status = 0;
  for (let i = 0; i < 4 && status !== 200; i += 1) status = (await http("POST", `${base}/control/reset`, { token, timeoutMs: 60_000 })).status;
  if (status !== 200) throw new Error(`reset of ${base} gave ${status}`);
}
