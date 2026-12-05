import { describe, expect, it } from "vitest";
import {
  AdmitcardGenerateJobSchema, Decimal2Schema, Decimal6Schema, InvariantResultSchema, JOB_SCHEMAS, MARK_SCALE,
  MarkingValueSchema, PARAM_SCALE, ScoringJobSchema, SnapshotEntrySchema, encodeSnapshotLine, parseSnapshotLine,
  scoringApi, PageQuerySchema,
} from "../src/index.js";

const entry = {
  candidateId: "C0000123", shiftId: "S1", sheetId: "sh-1", imageSha256: "b".repeat(64), keyVersion: 1,
  normalisationVersion: null, raw: "72.25", normalised: null, correct: 80, wrong: 10, blank: 60, dropped: 0,
  rank: null, selectedPost: null, departmentId: null, changed: false, explanation: null,
};

describe("normalisation constants", () => {
  it("fixes the scales", () => {
    expect(PARAM_SCALE).toBe(6);
    expect(MARK_SCALE).toBe(2);
  });
  it("accepts and rejects decimal strings", () => {
    expect(Decimal2Schema.safeParse("72.25").success).toBe(true);
    expect(Decimal2Schema.safeParse("-0.25").success).toBe(true);
    expect(Decimal2Schema.safeParse("72.2").success).toBe(false);
    expect(Decimal2Schema.safeParse("72.255").success).toBe(false);
    expect(Decimal6Schema.safeParse("61.234500").success).toBe(true);
    expect(Decimal6Schema.safeParse("61.2345").success).toBe(false);
    expect(MarkingValueSchema.safeParse("-0.25").success).toBe(true);
    expect(MarkingValueSchema.safeParse("1").success).toBe(true);
    expect(MarkingValueSchema.safeParse("0.255").success).toBe(false);
  });
});

describe("snapshot", () => {
  it("round-trips one line", () => {
    expect(parseSnapshotLine(encodeSnapshotLine(entry as never))).toEqual(entry);
  });
  it("rejects a missing provenance field", () => {
    const { imageSha256: _drop, ...rest } = entry;
    expect(SnapshotEntrySchema.safeParse(rest).success).toBe(false);
  });
});

describe("jobs", () => {
  it("has a schema for every queue", () => {
    expect(Object.keys(JOB_SCHEMAS).sort()).toEqual([
      "admitcard.generate", "allocation.jobs", "notify.sms", "notify.webhook", "notify.whatsapp", "scanning.ingest", "scoring.jobs",
    ]);
  });
  it("validates the scoring job union", () => {
    expect(ScoringJobSchema.safeParse({ kind: "rescore_chunk", runId: "r", chunkNo: 0 }).success).toBe(true);
    expect(ScoringJobSchema.safeParse({ kind: "build_revision", pipelineRunId: "p", kindOfRevision: "final", reason: "x" }).success).toBe(true);
    expect(ScoringJobSchema.safeParse({ kind: "build_revision", pipelineRunId: "p" }).success).toBe(false);
    expect(AdmitcardGenerateJobSchema.safeParse({ candidateId: "bad", cardVersion: 1 }).success).toBe(false);
  });
});

describe("api", () => {
  it("clamps paging limits", () => {
    expect(PageQuerySchema.parse({}).limit).toBe(1000);
    expect(PageQuerySchema.safeParse({ limit: "5001" }).success).toBe(false);
    expect(PageQuerySchema.parse({ limit: "5000" }).limit).toBe(5000);
  });
  it("accepts an invariant result with evidence", () => {
    const ok = InvariantResultSchema.safeParse({
      id: "INV2", name: "capacity", status: "PASS",
      evidence: [{ source: "runner-oracle", check: "seat counts", checked: 10, violations: 0, sample: [] }],
    });
    expect(ok.success).toBe(true);
    expect(InvariantResultSchema.safeParse({ id: "INV11", name: "x", status: "PASS", evidence: [] }).success).toBe(false);
  });
  it("has no candidate marks route schema on scoring, only the controller view", () => {
    expect(Object.keys(scoringApi)).toContain("CandidateMarksViewSchema");
    expect(Object.keys(scoringApi).some((k) => /^My(Marks|Result)/.test(k))).toBe(false);
  });
});
