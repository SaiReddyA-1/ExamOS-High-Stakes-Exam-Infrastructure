// Unit tests (no broker, no database): envelope schema, wait tiers, routing keys, registry and upcast.
import { z } from "zod";
import { describe, expect, it } from "vitest";
import {
  defineEvent,
  dlqFor,
  envelopeSchema,
  eventsQueueFor,
  getSchema,
  jobTypeFor,
  registerUpcaster,
  routingKeyFor,
  upcast,
  waitTierFor,
  type Envelope,
} from "@ph/contracts";

const valid: Envelope = {
  id: "7f2c1d1e-5b6a-4f7e-9c3d-2a1b0c9d8e7f",
  type: "seat.assigned",
  version: 1,
  occurredAt: "2026-12-20T10:00:00+05:30",
  producer: "allocation",
  traceId: "trace-1",
  subject: "C0000001",
  payload: { a: 1 },
};

describe("envelope schema", () => {
  it("accepts a valid envelope and drops unknown top-level fields", () => {
    const parsed = envelopeSchema.parse({ ...valid, extra: "ignored" });
    expect(parsed).toEqual(valid);
  });

  it.each(["id", "type", "version", "occurredAt", "producer", "traceId", "subject", "payload"] as const)("rejects a missing %s", (field) => {
    const copy: Record<string, unknown> = { ...valid };
    delete copy[field];
    expect(envelopeSchema.safeParse(copy).success).toBe(false);
  });

  it.each([
    ["id not a uuid", { id: "abc" }],
    ["version zero", { version: 0 }],
    ["version not an integer", { version: 1.5 }],
    ["occurredAt not ISO", { occurredAt: "yesterday" }],
  ])("rejects %s", (_name, change) => {
    expect(envelopeSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  });
});

describe("names", () => {
  it.each([
    [1, false, "ph.wait.5s"],
    [2, false, "ph.wait.30s"],
    [3, false, "ph.wait.120s"],
    [4, false, "ph.wait.120s"],
    [1, true, "ph.wait.1s"],
    [4, true, "ph.wait.1s"],
  ] as const)("waitTierFor(%i, test=%s) is %s", (attempt, testTier, tier) => {
    expect(waitTierFor(attempt, testTier)).toBe(tier);
  });

  it("builds routing keys, queue names and job types", () => {
    expect(routingKeyFor("seat.assigned", 2)).toBe("seat.assigned.v2");
    expect(eventsQueueFor("lookup")).toBe("lookup.events");
    expect(dlqFor("lookup.events")).toBe("lookup.events.dlq");
    expect(jobTypeFor("admitcard.generate")).toBe("job.admitcard.generate");
  });
});

describe("registry", () => {
  const A1 = z.object({ n: z.number() });
  const A2 = z.object({ n: z.number(), doubled: z.number() });
  const A3 = z.object({ total: z.number() });
  defineEvent("unit.a", 1, A1);
  defineEvent("unit.a", 2, A2);
  defineEvent("unit.a", 3, A3);
  registerUpcaster<z.infer<typeof A1>>("unit.a", 1, (p) => ({ n: p.n, doubled: p.n * 2 }));
  registerUpcaster<z.infer<typeof A2>>("unit.a", 2, (p) => ({ total: p.n + p.doubled }));

  it("finds schemas by type and version", () => {
    expect(getSchema("unit.a", 2)).toBe(A2);
    expect(getSchema("unit.a", 9)).toBeUndefined();
  });

  it("refuses a second, different schema for the same version and a second upcaster", () => {
    expect(defineEvent("unit.a", 1, A1)).toBe(A1);
    expect(() => defineEvent("unit.a", 1, A2)).toThrow("already defined");
    expect(() => registerUpcaster("unit.a", 1, (p) => p)).toThrow("already registered");
  });

  it("chains upcasters and validates the result against the target schema", () => {
    const env: Envelope = { ...valid, type: "unit.a", version: 1, payload: { n: 5 } };
    expect(upcast(env, 1)).toEqual(env);
    expect(upcast(env, 2).payload).toEqual({ n: 5, doubled: 10 });
    expect(upcast(env, 3)).toEqual({ ...env, version: 3, payload: { total: 15 } });
  });

  it("fails when the upcaster produces the wrong shape", () => {
    defineEvent("unit.b", 1, A1);
    defineEvent("unit.b", 2, A3);
    registerUpcaster<z.infer<typeof A1>>("unit.b", 1, (p) => ({ wrong: p.n }));
    expect(() => upcast({ ...valid, type: "unit.b", version: 1, payload: { n: 1 } }, 2)).toThrow();
  });
});
