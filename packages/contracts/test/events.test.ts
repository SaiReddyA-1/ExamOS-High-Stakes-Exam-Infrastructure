import { describe, expect, it } from "vitest";
import { EVENT_CATALOGUE, IntakeClosedSchema, getSchema, upcast, type AdmitcardIssuedV2, type Envelope } from "../src/index.js";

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

  it("names the intake.closed fields as decided: shiftId, sheetCount, sheetIdsHash", () => {
    const ok = { shiftId: "S2", sheetCount: 0, sheetIdsHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" };
    expect(IntakeClosedSchema.safeParse(ok).success).toBe(true);
    expect(IntakeClosedSchema.safeParse({ shiftId: "S2", scoreableSheets: 0, sheetSetHash: ok.sheetIdsHash }).success).toBe(false);
    expect(IntakeClosedSchema.safeParse({ ...ok, sheetIdsHash: "not-a-hash" }).success).toBe(false);
    expect(IntakeClosedSchema.safeParse({ ...ok, sheetCount: -1 }).success).toBe(false);
  });
});

describe("admitcard.issued upcaster", () => {
  const v1 = EVENT_CATALOGUE.find((e) => e.type === "admitcard.issued" && e.version === 1);
  const v2 = EVENT_CATALOGUE.find((e) => e.type === "admitcard.issued" && e.version === 2);
  const envOf = (payload: unknown): Envelope => ({
    id: "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed", type: "admitcard.issued", version: 1, occurredAt: "2026-12-20T10:00:00+05:30",
    producer: "admitcard", traceId: "trace-1", subject: "C0000123", payload,
  });

  it("turns the v1 example into exactly the v2 example and keeps the fact id and trace", () => {
    const out = upcast<AdmitcardIssuedV2>(envOf(v1?.example), 2);
    expect(out.version).toBe(2);
    expect(out.payload).toEqual(v2?.example);
    expect(out.id).toBe("1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed");
    expect(out.traceId).toBe("trace-1");
    expect(v2?.schema.safeParse(out.payload).success).toBe(true);
  });

  it("carries every v1 field into v2 (none dropped)", () => {
    const p = { ...(v1?.example as Record<string, unknown>), cardVersion: 3, assignmentVersion: 2, photoVersion: 4, reason: "reallocated", seatNo: 41 };
    const out = upcast<AdmitcardIssuedV2>(envOf(p), 2).payload;
    expect(out.card.version).toBe(3);
    expect(out.seat.assignmentVersion).toBe(2);
    expect(out.photoVersion).toBe(4);
    expect(out.cause).toBe("reallocated");
    expect(out.seat.seatNo).toBe(41);
    const leaves = (o: unknown): number => (typeof o === "object" && o !== null ? Object.values(o).reduce<number>((n, v) => n + leaves(v), 0) : 1);
    expect(leaves(out)).toBe(Object.keys(p).length);
  });

  it("leaves a v2 envelope as it is and refuses to go down", () => {
    const env2: Envelope = { ...envOf(v2?.example), version: 2 };
    expect(upcast(env2, 2).payload).toEqual(v2?.example);
    expect(() => upcast(env2, 1)).toThrow("cannot upcast");
  });
});
