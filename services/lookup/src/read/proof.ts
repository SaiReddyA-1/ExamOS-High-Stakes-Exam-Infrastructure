import { SelfCheckSchema } from "@ph/contracts";
import { clock, logger, runInvariants, signToken } from "@ph/platform";
import type { LookupSettings } from "../config.js";

const SERVICES = { registration: 4001, payments: 4002, allocation: 4003, admitcard: 4004, scanning: 4005, scoring: 4006, notifications: 4008 } as const;

export interface CheckSummary {
  id: string;
  name: string;
  ok: boolean;
  checked: number;
  violations: number;
}

export interface ServiceSummary {
  service: string;
  reachable: boolean;
  passed: number;
  failed: number;
  checks: CheckSummary[];
}

export interface InvariantsSummary {
  generatedAt: string;
  totals: { services: number; reachable: number; checks: number; passed: number; failed: number };
  services: ServiceSummary[];
}

/** Counts and verdicts only: the `sample` rows a service returns are dropped here, so nothing personal can pass through. */
export function summarise(service: string, raw: unknown): ServiceSummary {
  const parsed = SelfCheckSchema.array().safeParse(raw);
  if (!parsed.success) return { service, reachable: false, passed: 0, failed: 0, checks: [] };
  const checks = parsed.data.map((c) => ({ id: c.id, name: c.name, ok: c.ok, checked: c.checked, violations: c.violations }));
  const passed = checks.filter((c) => c.ok).length;
  return { service, reachable: true, passed, failed: checks.length - passed, checks };
}

export function totalsOf(services: ServiceSummary[]): InvariantsSummary["totals"] {
  const checks = services.flatMap((s) => s.checks);
  const passed = checks.filter((c) => c.ok).length;
  return { services: services.length, reachable: services.filter((s) => s.reachable).length, checks: checks.length, passed, failed: checks.length - passed };
}

function urlOf(name: string, port: number, env: NodeJS.ProcessEnv): string {
  return (env[`${name.toUpperCase()}_URL`] ?? `http://${name}:${port}`).replace(/\/+$/, "");
}

async function fetchChecks(name: string, port: number, token: string, settings: LookupSettings, env: NodeJS.ProcessEnv): Promise<ServiceSummary> {
  try {
    const res = await fetch(`${urlOf(name, port, env)}/ops/invariants`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(settings.LOOKUP_INVARIANTS_TIMEOUT_MS),
    });
    if (!res.ok) return summarise(name, null);
    return summarise(name, await res.json());
  } catch {
    return summarise(name, null);
  }
}

async function collect(settings: LookupSettings, env: NodeJS.ProcessEnv): Promise<InvariantsSummary> {
  const token = signToken({ sub: "proof-aggregator", role: "controller" }, 60);
  const remote = await Promise.all(Object.entries(SERVICES).map(([name, port]) => fetchChecks(name, port, token, settings, env)));
  const own = summarise("lookup", await runInvariants());
  const services = [own, ...remote];
  return { generatedAt: clock.iso(), totals: totalsOf(services), services };
}

/** One summary shared by every caller for `ttlMs` of real time, and one fan-out at a time however many callers arrive. */
export function createInvariantsSummary(settings: LookupSettings, env: NodeJS.ProcessEnv = process.env): () => Promise<InvariantsSummary> {
  let value: InvariantsSummary | undefined;
  let at = Number.NEGATIVE_INFINITY;
  let inflight: Promise<InvariantsSummary> | undefined;
  return async () => {
    if (value && clock.realNow() - at < settings.LOOKUP_INVARIANTS_TTL_MS) return value;
    inflight ??= collect(settings, env)
      .then((v) => {
        value = v;
        at = clock.realNow();
        return v;
      })
      .catch((err: unknown) => {
        logger.warn({ err: (err as Error).name }, "invariants summary failed");
        throw err;
      })
      .finally(() => {
        inflight = undefined;
      });
    return inflight;
  };
}
