import type { SelfCheck } from "@ph/contracts";

type CheckFn = () => Promise<SelfCheck[]>;
type ResetFn = () => Promise<void>;

const checks: CheckFn[] = [];
const resets: ResetFn[] = [];

export function registerInvariants(fn: CheckFn): void {
  checks.push(fn);
}

export function registerReset(fn: ResetFn): void {
  resets.push(fn);
}

export async function runInvariants(): Promise<SelfCheck[]> {
  const out: SelfCheck[] = [];
  for (const fn of checks) out.push(...(await fn()));
  return out;
}

export async function runResetHooks(): Promise<void> {
  for (const fn of resets) await fn();
}

/** For tests only. */
export function clearRegistrations(): void {
  checks.length = 0;
  resets.length = 0;
}
