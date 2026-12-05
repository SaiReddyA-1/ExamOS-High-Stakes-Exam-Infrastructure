import type { z } from "zod";
import type { Envelope } from "./envelope.js";

type Upcaster = (payload: unknown) => unknown;

const schemas = new Map<string, z.ZodType>();
const upcasters = new Map<string, Upcaster>();

function keyOf(type: string, version: number): string {
  return `${type}.v${version}`;
}

/** Registers the payload schema of one version of one event type. Returns the schema for convenience. */
export function defineEvent<S extends z.ZodType>(type: string, version: number, schema: S): S {
  const key = keyOf(type, version);
  const existing = schemas.get(key);
  if (existing && existing !== schema) {
    throw new Error(`event ${key} is already defined with a different schema`);
  }
  schemas.set(key, schema);
  return schema;
}

export function getSchema(type: string, version: number): z.ZodType | undefined {
  return schemas.get(keyOf(type, version));
}

/**
 * Registers the conversion of a payload from `fromVersion` to `fromVersion + 1`.
 * The consume wrapper has already validated the payload against the `fromVersion` schema,
 * which is why the input can be typed by the caller.
 */
export function registerUpcaster<From>(type: string, fromVersion: number, fn: (payload: From) => unknown): void {
  const key = keyOf(type, fromVersion);
  if (upcasters.has(key)) throw new Error(`upcaster for ${key} is already registered`);
  upcasters.set(key, (payload) => fn(payload as From));
}

/**
 * Converts an envelope to `toVersion` by applying the registered upcasters one version at a time.
 * The id, trace and subject stay the same: it is still the same fact. The result is validated
 * against the target schema when one is registered.
 */
export function upcast<T = unknown>(env: Envelope, toVersion: number): Envelope<T> {
  if (env.version > toVersion) {
    throw new Error(`cannot upcast ${env.type} from v${env.version} down to v${toVersion}`);
  }
  let payload = env.payload;
  for (let version = env.version; version < toVersion; version += 1) {
    const fn = upcasters.get(keyOf(env.type, version));
    if (!fn) throw new Error(`no upcaster for ${env.type} v${version} to v${version + 1}`);
    payload = fn(payload);
  }
  const target = getSchema(env.type, toVersion);
  const checked = target ? target.parse(payload) : payload;
  return { ...env, version: toVersion, payload: checked as T };
}
