// What the consume wrapper accepts before a handler runs: the envelope, then the payload against the
// registered event schema or, on a job queue, against JOB_SCHEMAS[queue] with type job.<queue> v1.
import { describe, expect, it } from "vitest";
import { JOB_SCHEMAS } from "@ph/contracts";
import { parseMessage, type JobContract } from "../../src/bus/parse.js";

const ADMITCARD: JobContract = { type: "job.admitcard.generate", schema: JOB_SCHEMAS["admitcard.generate"] };

function envelope(type: string, payload: unknown, version = 1): Buffer {
  return Buffer.from(JSON.stringify({
    id: "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed", type, version, occurredAt: "2026-12-20T10:00:00+05:30",
    producer: "admitcard", traceId: "trace-1", subject: "admitcard.generate", payload,
  }));
}

describe("parseMessage for a job queue", () => {
  it("accepts a valid job and hands over the parsed payload (unknown fields dropped)", () => {
    const parsed = parseMessage(envelope("job.admitcard.generate", { candidateId: "C0000001", cardVersion: 2, extra: "x" }), ADMITCARD);
    expect(parsed).toMatchObject({ ok: true, env: { payload: { candidateId: "C0000001", cardVersion: 2 } } });
    if (parsed.ok) expect(parsed.env.payload).not.toHaveProperty("extra");
  });

  it.each([
    ["a bad candidate id", { candidateId: "123", cardVersion: 1 }],
    ["a missing field", { candidateId: "C0000001" }],
    ["a zero version", { candidateId: "C0000001", cardVersion: 0 }],
    ["no payload object", "C0000001"],
  ])("rejects %s", (_name, payload) => {
    const parsed = parseMessage(envelope("job.admitcard.generate", payload), ADMITCARD);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(/^invalid payload/);
  });

  it("rejects a job of another queue or version on this queue", () => {
    const other = parseMessage(envelope("job.scanning.ingest", { sheetId: "s1" }), ADMITCARD);
    expect(other).toEqual({ ok: false, error: "job job.scanning.ingest v1 on a queue that takes job.admitcard.generate v1" });
    expect(parseMessage(envelope("job.admitcard.generate", { candidateId: "C0000001", cardVersion: 1 }, 2), ADMITCARD).ok).toBe(false);
  });

  it("validates every queue's discriminated union (scoring)", () => {
    const scoring: JobContract = { type: "job.scoring.jobs", schema: JOB_SCHEMAS["scoring.jobs"] };
    expect(parseMessage(envelope("job.scoring.jobs", { kind: "rescore_chunk", runId: "r1", chunkNo: 0 }), scoring).ok).toBe(true);
    expect(parseMessage(envelope("job.scoring.jobs", { kind: "rescore_everything", runId: "r1" }), scoring).ok).toBe(false);
  });
});

describe("parseMessage for an events queue", () => {
  it("rejects bodies that are not JSON or not an envelope", () => {
    expect(parseMessage(Buffer.from("not json"))).toEqual({ ok: false, error: "message body is not JSON" });
    const bad = parseMessage(Buffer.from(JSON.stringify({ id: "nope" })));
    expect(bad.ok).toBe(false);
  });

  it("checks a registered event's payload and lets an unregistered test type through", () => {
    expect(parseMessage(envelope("fee.paid", { candidateId: "C0000001" })).ok).toBe(false);
    expect(parseMessage(envelope("b1test.thing", { anything: true })).ok).toBe(true);
  });
});
