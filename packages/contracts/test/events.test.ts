import { describe, expect, it } from "vitest";
import { EVENT_CATALOGUE, getSchema } from "../src/index.js";

const EXPECTED_TYPES = [
  "application.submitted", "application.confirmed", "photo.updated", "fee.paid", "objection.fee.paid", "refund.completed",
  "allocation.completed", "seat.assigned", "centre.cancelled", "admitcard.run.started", "admitcard.issued",
  "admitcard.invalidated", "sheet.received", "sheet.read", "sheet.review.required", "sheet.review.resolved",
  "sheet.quarantined", "sheet.flagged", "intake.closed", "key.published", "objection.created", "objection.resolved",
  "rescore.completed", "result.revision.approved", "selection.changed", "notification.delivered", "ops.alert",
];

function withoutField(example: unknown, key: string): unknown {
  const copy: Record<string, unknown> = { ...(example as Record<string, unknown>) };
  delete copy[key];
  return copy;
}

describe("event catalogue", () => {
  it("covers every event type of the contract", () => {
    expect([...new Set(EVENT_CATALOGUE.map((e) => e.type))].sort()).toEqual([...EXPECTED_TYPES].sort());
  });

  it.each(EVENT_CATALOGUE.map((e) => [`${e.type}.v${e.version}`, e] as const))("%s accepts its example", (_name, e) => {
    expect(e.schema.safeParse(e.example).success).toBe(true);
  });

  it.each(EVENT_CATALOGUE.map((e) => [`${e.type}.v${e.version}`, e] as const))("%s rejects a missing field", (_name, e) => {
    for (const key of Object.keys(e.example as object)) {
      expect(e.schema.safeParse(withoutField(e.example, key)).success, `without ${key}`).toBe(false);
    }
  });

  it.each(EVENT_CATALOGUE.map((e) => [`${e.type}.v${e.version}`, e] as const))("%s is registered", (_name, e) => {
    expect(getSchema(e.type, e.version)).toBeDefined();
  });

  it("ignores unknown fields (tolerant reader)", () => {
    const e = EVENT_CATALOGUE.find((x) => x.type === "fee.paid");
    expect(e?.schema.safeParse({ ...(e.example as object), extra: 1 }).success).toBe(true);
  });

  it("rejects a bad candidate id and a bad shift", () => {
    const seat = EVENT_CATALOGUE.find((x) => x.type === "intake.closed");
    expect(seat?.schema.safeParse({ ...(seat.example as object), shiftId: "S9" }).success).toBe(false);
    const fee = EVENT_CATALOGUE.find((x) => x.type === "fee.paid");
    expect(fee?.schema.safeParse({ ...(fee.example as object), candidateId: "123" }).success).toBe(false);
  });
});
