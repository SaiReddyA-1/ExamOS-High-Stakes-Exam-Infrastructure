import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

const store = new AsyncLocalStorage<{ traceId: string }>();

export function withTrace<T>(traceId: string, fn: () => Promise<T>): Promise<T> {
  return store.run({ traceId }, fn);
}

/** Runs a synchronous callback chain (Express middleware) inside a trace. */
export function runInTrace<T>(traceId: string, fn: () => T): T {
  return store.run({ traceId }, fn);
}

/** The trace id of the running request, message or tick; a fresh id when there is none. */
export function currentTraceId(): string {
  return store.getStore()?.traceId ?? randomUUID();
}

export function hasTrace(): boolean {
  return store.getStore() !== undefined;
}

export function newTraceId(): string {
  return randomUUID();
}
