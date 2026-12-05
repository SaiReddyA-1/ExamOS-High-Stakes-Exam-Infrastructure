// Each wave 1 outside check: clean data passes, and data broken on purpose is a violation
// (CONVENTIONS 11: an invariant check must be able to fail).
import { createHash } from "node:crypto";
import type { SnapshotEntry } from "@ph/contracts";
import { formatScaled, makeAnswers, makeKey, paramsOf, scoreSheet } from "@ph/testkit";
import { describe, expect, it } from "vitest";
import { evaluateDeadLetters, evaluateOutbox } from "../src/invariants/backlog.js";
import { compareSummary, evaluatePayers, evaluateRefunds, evaluateSettledPerOrder } from "../src/invariants/inv01.js";
import { evaluateAccessibility, seatMeetsNeeds } from "../src/invariants/inv03.js";
import {
  evaluateHubVsManifest, evaluateReleasedPerCandidate, evaluateRequestedBatches, evaluateScores, evaluateSheetsVsManifest,
} from "../src/invariants/inv04.js";
import type { ScanState, ScoreRow, SheetRow } from "../src/invariants/inv04.js";
import { evaluateMarks, evaluateNormalised, evaluateParams, evaluateProvenance, evaluateRanks } from "../src/invariants/inv05.js";
import type { NormView } from "../src/invariants/inv05.js";
import { evaluateDiff, evaluateRevisionList } from "../src/invariants/inv07.js";
import { evaluateCardCoverage, evaluateCardUniqueness } from "../src/invariants/inv08.js";
import type { CardRow } from "../src/invariants/inv08.js";
import { forgedTokens, judgeProbe, limiterId, opsProbes } from "../src/invariants/inv10.js";
import type { GatewayLedgerEntry, HubLedgerEntry } from "../src/invariants/ledgers.js";
import { parseDelta, questionDeltas } from "../src/invariants/marks.js";
import { parseSnapshot } from "../src/invariants/snapshots.js";
import { applyChanges } from "../src/scenarios/lib/flows.js";
import { isoFromMs, isoPlusMs } from "../src/scenarios/lib/util.js";
import { sheetSetHash } from "../src/scenarios/s10.js";
import type { AssignmentItem } from "../src/contract-shapes.js";
import { probeCandidate } from "../src/world.js";
import type { KeyRecord } from "../src/world.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe("INV1 gateway ledger", () => {
  let seq = 0;
  const at = "2026-12-06T00:00:00.000Z";
  const charge = (orderRef: string, attemptRef: string, status: "succeeded" | "failed" = "succeeded"): GatewayLedgerEntry =>
    ({ seq: ++seq, kind: "charge", attemptRef, orderRef, gatewayTxnId: `t-${attemptRef}`, refundOf: null, amountPaise: 50000, status, refundRef: null, at });
  // Refunds are `completed` in the gateway contract (simulatorsApi.GatewayLedgerEntrySchema).
  const refund = (of: string): GatewayLedgerEntry => ({ seq: ++seq, kind: "refund", attemptRef: "r", orderRef: "o", gatewayTxnId: `rf-${seq}`, refundOf: of, amountPaise: 50000, status: "completed", refundRef: `ref-${seq}`, at });
  const clean = [charge("o1", "a1"), charge("o2", "a2", "failed"), charge("o2", "a3")];

  it("one settled charge per order is clean", () => {
    expect(evaluateSettledPerOrder(clean)).toMatchObject({ source: "simulator-ledger", checked: 2, violations: 0 });
    expect(evaluatePayers([{ candidateId: "C0000001", orderId: "o1", expectPaid: true, declinedFirst: false }, { candidateId: "C0000002", orderId: "o2", expectPaid: true, declinedFirst: true }], clean).violations).toBe(0);
  });
  it("two settled charges on one order is a violation; a refunded surplus is not", () => {
    expect(evaluateSettledPerOrder([...clean, charge("o1", "a9")]).violations).toBe(1);
    expect(evaluateSettledPerOrder([...clean, charge("o1", "a9"), refund("t-a9")]).violations).toBe(0);
  });
  it("a refund twice, or of nothing, is a violation", () => {
    expect(evaluateRefunds([...clean, refund("t-a1"), refund("t-a1")]).violations).toBe(1);
    expect(evaluateRefunds([...clean, refund("t-zz")]).violations).toBe(1);
  });
  it("a paid order with no settled charge is a violation", () => {
    expect(evaluatePayers([{ candidateId: "C0000001", orderId: "o1", expectPaid: true, declinedFirst: false }, { candidateId: "C0000002", orderId: "o2", expectPaid: true, declinedFirst: true }, { candidateId: "C0000003", orderId: "o9", expectPaid: true, declinedFirst: false }], clean).violations).toBe(1);
  });
  it("platform totals that differ from the gateway are a violation", () => {
    const summary = { orders: { created: 0, pending: 0, paid: 2, waived: 0 }, attempts: { pending: 0, succeeded: 2, failed: 1, surplus: 0 }, charges: { count: 2, amountPaise: 100000 }, refunds: { count: 0, amountPaise: 0 } };
    expect(compareSummary(summary, clean, {}).violations).toBe(0);
    expect(compareSummary({ ...summary, charges: { count: 3, amountPaise: 150000 } }, clean, {}).violations).toBe(2);
    expect(compareSummary(summary, clean, { feePaidOverOne: [{ candidateId: "C0000001", count: 2 }] }).violations).toBe(1);
  });
});

describe("INV3 accessibility (audit X1)", () => {
  const seat = (candidateId: string, seatType: AssignmentItem["seatType"]): AssignmentItem => ({ candidateId, version: 1, centreId: "c", shiftId: "S1", seatNo: 1, seatType, status: "active", runId: "r" });
  const applicants = {
    C0000001: { dob: "2000-01-01", needs: { groundFloor: false, scribe: true }, feeCategory: "waived" as const },
    C0000002: { dob: "2000-01-01", needs: { groundFloor: true, scribe: false }, feeCategory: "waived" as const },
  };
  it("scribe on scribe, ground on ground or scribe is clean", () => {
    expect(evaluateAccessibility(applicants, [seat("C0000001", "scribe"), seat("C0000002", "scribe")])).toMatchObject({ checked: 2, violations: 0 });
    expect(seatMeetsNeeds({ groundFloor: true, scribe: false }, "ground")).toBe(true);
  });
  it("a scribe need on a general seat, or a ground need on a general seat, is a violation", () => {
    expect(evaluateAccessibility(applicants, [seat("C0000001", "ground"), seat("C0000002", "general")]).violations).toBe(2);
  });
});

describe("INV4 hub ledger, manifest, sheets and scores", () => {
  const hubLine = (seq: number, sheetRef: string, outcome: HubLedgerEntry["outcome"]): HubLedgerEntry =>
    ({ seq, batchRef: "B", sheetRef, sha256: sha(sheetRef), outcome, size: 100, httpStatus: outcome === "declared" ? null : 201, at: "2026-12-06T00:00:00.000Z" });
  const hub: HubLedgerEntry[] = [1, 2, 3].map((i) => hubLine(i, `s${i}`, "sent"));
  const sheet = (i: number, over: Partial<SheetRow> = {}): SheetRow => ({ sheetId: `sh${i}`, sha256: sha(`s${i}`), candidateId: `C000000${i}`, shiftId: "S1", status: "released", batchId: "b1", sheetRef: `s${i}`, readVersion: 1, ...over });
  const state = (over: Partial<ScanState> = {}): ScanState => ({
    batches: [{ batchId: "b1", hubId: "hub-01", batchRef: "B", shiftId: "S1", status: "complete", expected: 3, stored: 3 }],
    manifests: new Map([["b1", [1, 2, 3].map((i) => ({ sheetRef: `s${i}`, sha256: sha(`s${i}`), status: "stored" as const }))]]),
    sheets: [sheet(1), sheet(2), sheet(3)],
    ...over,
  });
  const score = (i: number, keyVersion = 1): ScoreRow => ({ sheetId: `sh${i}`, candidateId: `C000000${i}`, shiftId: "S1", keyVersion, raw: "10.00", correct: 10, wrong: 0, blank: 140, dropped: 0 });
  const upload = { hubId: "hub-01", batchRef: "B", shiftId: "S1" as const, candidateIds: ["C0000001", "C0000002", "C0000003"], expectComplete: true };

  it("matching records are clean", () => {
    const s = state();
    expect(evaluateHubVsManifest(hub, s).violations).toBe(0);
    expect(evaluateRequestedBatches([upload], s).violations).toBe(0);
    expect(evaluateSheetsVsManifest(s).violations).toBe(0);
    expect(evaluateReleasedPerCandidate(s.sheets).violations).toBe(0);
    expect(evaluateScores(s.sheets, [score(1), score(2), score(3)], { S1: 1 })).toMatchObject({ checked: 3, violations: 0 });
  });
  it("a manifest entry the hub never declared, or a missing one, is a violation", () => {
    expect(evaluateHubVsManifest(hub.slice(0, 2), state()).violations).toBe(1);
    expect(evaluateHubVsManifest([...hub, hubLine(9, "s4", "sent")], state()).violations).toBe(1);
  });
  it("an entry still missing after the upload finished is a violation", () => {
    const m = new Map([["b1", [{ sheetRef: "s1", sha256: sha("s1"), status: "stored" as const }, { sheetRef: "s2", sha256: sha("s2"), status: "missing" as const }, { sheetRef: "s3", sha256: sha("s3"), status: "stored" as const }]]]);
    expect(evaluateRequestedBatches([upload], state({ manifests: m })).violations).toBe(1);
  });
  it("the same image stored twice, or a stored entry with no sheet, is a violation", () => {
    expect(evaluateSheetsVsManifest(state({ sheets: [sheet(1), sheet(2), sheet(3), sheet(3, { sheetId: "sh9" })] })).violations).toBe(1);
    expect(evaluateSheetsVsManifest(state({ sheets: [sheet(1), sheet(2)] })).violations).toBe(1);
  });
  it("two released sheets for one candidate is a violation", () => {
    expect(evaluateReleasedPerCandidate([sheet(1), sheet(2, { candidateId: "C0000001" })]).violations).toBe(1);
  });
  it("a deleted score row (P1-G acceptance) or a score twice is a violation", () => {
    expect(evaluateScores(state().sheets, [score(1), score(2)], { S1: 1 }).violations).toBe(1);
    expect(evaluateScores(state().sheets, [score(1), score(2), score(3), score(3)], { S1: 1 }).violations).toBe(1);
    expect(evaluateScores(state().sheets, [score(1), score(2), score(3)], { S1: 2 }).violations).toBe(1);
  });
});

// A tiny exam: 3 candidates on S1, key from the testkit, answers from the testkit.
const SEED = 7;
const base = makeKey(SEED, "S1");
const k1: KeyRecord = { shiftId: "S1", keyVersion: 1, items: base.items, marking: base.marking, final: false };
const k2: KeyRecord = { shiftId: "S1", keyVersion: 2, items: applyChanges(base.items, [{ questionNo: 1, accepted: [base.items[0]?.accepted[0] === "A" ? "B" : "A"] }, { questionNo: 2, dropped: true }]), marking: base.marking, final: true };
const ids = ["C0000001", "C0000002", "C0000003"];
const answers = new Map(ids.map((id) => [`sh-${id}`, makeAnswers(SEED, id, "S1")]));
const raw = (id: string, key: KeyRecord) => scoreSheet(answers.get(`sh-${id}`) as string, key.items, key.marking);

function entry(id: string, key: KeyRecord, over: Partial<SnapshotEntry> = {}): SnapshotEntry {
  const s = raw(id, key);
  return {
    candidateId: id, shiftId: "S1", sheetId: `sh-${id}`, imageSha256: sha(id), keyVersion: key.keyVersion, normalisationVersion: null,
    raw: formatScaled(s.rawHundredths, 2), normalised: null, correct: s.correct, wrong: s.wrong, blank: s.blank, dropped: s.dropped,
    rank: null, selectedPost: null, departmentId: null, changed: false, explanation: null, ...over,
  };
}

describe("INV5 marks oracle", () => {
  const rows = ids.map((id) => ({ ...entry(id, k1), label: "t" }));
  it("marks equal to the oracle are clean; one wrong mark is a violation", () => {
    expect(evaluateMarks(rows, answers, [k1])).toMatchObject({ checked: 3, violations: 0 });
    expect(evaluateMarks([{ ...rows[0]!, raw: "1.00" }, ...rows.slice(1)], answers, [k1]).violations).toBe(1);
    expect(evaluateMarks(rows, answers, []).violations).toBe(3);
  });
  it("provenance against scanning: a different image hash is a violation", () => {
    const sheets = new Map(ids.map((id) => [`sh-${id}`, { sheetId: `sh-${id}`, sha256: sha(id), candidateId: id, shiftId: "S1" as const, status: "released" as const, batchId: "b", sheetRef: id, readVersion: 1 }]));
    const es = ids.map((id) => entry(id, k1));
    expect(evaluateProvenance(1, es, sheets).violations).toBe(0);
    expect(evaluateProvenance(1, [{ ...es[0]!, imageSha256: sha("x") }, ...es.slice(1)], sheets).violations).toBe(1);
    expect(evaluateProvenance(1, [es[1]!, es[0]!, es[2]!], sheets).violations).toBe(1);
  });
  it("parameters and normalised marks: oracle values are clean, a moved parameter or mark is a violation", () => {
    const scores = ids.map((id) => ({ ...entry(id, k1), keyVersion: 1 }));
    const p = paramsOf(scores.map((s) => raw(s.candidateId, k1).rawHundredths));
    // One shift only (the contract schema lists all three; a one-shift exam keeps the arithmetic visible).
    const view = { version: 1, reason: "r", keyVersions: { S1: 1 }, overall: { mean: formatScaled(p.meanMicro, 6), sd: formatScaled(p.sdMicro, 6) }, shifts: { S1: { mean: formatScaled(p.meanMicro, 6), sd: formatScaled(p.sdMicro, 6), n: 3 } } } as unknown as NormView;
    const released = new Set(scores.map((s) => s.sheetId));
    expect(evaluateParams(view, scores, released, undefined).violations).toBe(0);
    expect(evaluateParams({ ...view, overall: { ...view.overall, mean: formatScaled(p.meanMicro + 5n, 6) } }, scores, released, undefined).violations).toBe(1);
    // With one shift, normalised equals raw (mean and sd are the same both sides).
    const es = ids.map((id) => entry(id, k1, { normalisationVersion: 1, normalised: entry(id, k1).raw }));
    expect(evaluateNormalised(2, es, new Map([[1, view]]))).toMatchObject({ checked: 3, violations: 0 });
    expect(evaluateNormalised(2, [{ ...es[0]!, normalised: "0.01" }, ...es.slice(1)], new Map([[1, view]])).violations).toBe(1);
  });
  it("rank order: contract order is clean, a swap is a violation", () => {
    const applicants = Object.fromEntries(ids.map((id, i) => [id, { dob: `199${i}-01-01`, needs: { groundFloor: false, scribe: false }, feeCategory: "waived" as const }]));
    const es = [entry("C0000001", k1, { normalised: "50.00", wrong: 3 }), entry("C0000002", k1, { normalised: "50.00", wrong: 1 }), entry("C0000003", k1, { normalised: "70.00", wrong: 9 })];
    const ranked = [{ ...es[0]!, rank: 3 }, { ...es[1]!, rank: 2 }, { ...es[2]!, rank: 1 }];
    expect(evaluateRanks(2, ranked, applicants)).toMatchObject({ checked: 3, violations: 0 });
    expect(evaluateRanks(2, [{ ...ranked[0]!, rank: 2 }, { ...ranked[1]!, rank: 3 }, ranked[2]!], applicants).violations).toBe(2);
  });
});

describe("INV7 revisions and explanations", () => {
  it("revision numbers from 1 without gaps, with reasons", () => {
    const r = (revisionNo: number, reason = "why") => ({ revisionNo, kind: "provisional" as const, reason, status: "draft" as const, publishAt: null, entryCount: 1, supersedes: null });
    expect(evaluateRevisionList([r(1), r(2)], [1, 2]).violations).toBe(0);
    expect(evaluateRevisionList([r(1), r(3)], [1]).violations).toBeGreaterThan(0);
    expect(evaluateRevisionList([r(1, " ")], [1]).violations).toBe(1);
  });
  const explained = (id: string): SnapshotEntry => {
    const before = entry(id, k1);
    const deltas = questionDeltas(answers.get(`sh-${id}`) as string, k1, k2);
    const after = entry(id, k2);
    const changed = before.raw !== after.raw;
    return {
      ...after, changed,
      explanation: changed ? {
        previousRevision: 1, rawBefore: before.raw, rawAfter: after.raw, normalisedBefore: null, normalisedAfter: null, normalisationNote: null,
        questions: [...deltas].map(([q, d]) => ({ questionNo: q, yourAnswer: "A", before: "x", after: "y", delta: (d > 0n ? "+" : "") + formatScaled(d, 2) })),
      } : null,
    };
  };
  const prev = ids.map((id) => entry(id, k1));
  const next = ids.map(explained);
  it("correct explanations are clean", () => {
    expect(evaluateDiff(1, prev, 2, next, answers, [k1, k2])).toMatchObject({ checked: 3, violations: 0 });
  });
  it("a changed entry without explanation, a missing question, or a vanished candidate is a violation", () => {
    const changedOne = next.findIndex((e) => e.changed);
    expect(changedOne).toBeGreaterThanOrEqual(0);
    const noEx = next.map((e, i) => (i === changedOne ? { ...e, explanation: null } : e));
    expect(evaluateDiff(1, prev, 2, noEx, answers, [k1, k2]).violations).toBe(1);
    const dropQ = next.map((e, i) => (i === changedOne && e.explanation ? { ...e, explanation: { ...e.explanation, questions: e.explanation.questions.slice(1) } } : e));
    expect(evaluateDiff(1, prev, 2, dropQ, answers, [k1, k2]).violations).toBe(1);
    expect(evaluateDiff(1, prev, 2, next.slice(1), answers, [k1, k2]).violations).toBeGreaterThan(0);
  });
  it("deltas parse with or without a plus sign", () => {
    expect(parseDelta("+1.25")).toBe(125n);
    expect(parseDelta("-0.25")).toBe(-25n);
  });
  it("snapshot NDJSON parses with the contract schema", () => {
    expect(parseSnapshot(`${JSON.stringify(prev[0])}\n${JSON.stringify(prev[1])}\n`)).toHaveLength(2);
  });
});

describe("INV8 cards", () => {
  const card = (candidateId: string, version: number, status: CardRow["status"] = "valid"): CardRow => ({ cardId: `${candidateId}-${version}`, candidateId, version, status, qrToken: "t", objectKey: `${candidateId}/v${version}.pdf`, assignmentVersion: 1, photoVersion: 1 });
  it("one valid card each is clean", () => {
    const cards = [card("C0000001", 1, "superseded"), card("C0000001", 2), card("C0000002", 1)];
    expect(evaluateCardUniqueness(cards).violations).toBe(0);
    expect(evaluateCardCoverage(["C0000001", "C0000002"], cards).violations).toBe(0);
  });
  it("two valid cards, a version twice, or a gap is a violation", () => {
    expect(evaluateCardUniqueness([card("C0000001", 1), card("C0000001", 2)]).violations).toBe(1);
    expect(evaluateCardUniqueness([card("C0000001", 1, "superseded"), card("C0000001", 1)]).violations).toBe(1);
    expect(evaluateCardCoverage(["C0000001", "C0000002"], [card("C0000001", 1)]).violations).toBe(1);
  });
});

describe("INV10 additions", () => {
  it("probes every service's ops and control routes, reset last", () => {
    const p = opsProbes();
    expect(p).toHaveLength(8 * 5);
    expect(p.slice(-8).every((x) => x.path === "/control/reset")).toBe(true);
    expect(judgeProbe(p[0]!, { status: 200, body: [], headers: new Headers() }, [])).toMatch(/answered 200/);
    expect(judgeProbe(p[0]!, { status: 403, body: {}, headers: new Headers() }, [])).toBeNull();
  });
  it("forged tokens and the limiter id", () => {
    const [wrong, none] = forgedTokens("C0000001");
    expect(wrong?.token.split(".")).toHaveLength(3);
    expect(none?.token.endsWith(".")).toBe(true);
    expect(limiterId(probeCandidate("C0000042"))).toMatch(/^C99\d{5}$/);
  });
});

describe("backlog after a scenario", () => {
  const b = (count: number, unpublished: number | null) => [{ service: "scoring" as const, deadLetters: [{ name: "scoring.jobs.dlq", count }], outboxUnpublished: unpublished }];
  it("empty dead-letter queues and outbox are clean; anything parked is a violation unless expected", () => {
    expect(evaluateDeadLetters(b(0, 0), {}).violations).toBe(0);
    expect(evaluateDeadLetters(b(1, 0), {}).violations).toBe(1);
    expect(evaluateDeadLetters(b(1, 0), { "scoring.jobs.dlq": 1 }).violations).toBe(0);
    expect(evaluateOutbox(b(0, 3)).violations).toBe(1);
    expect(evaluateOutbox(b(0, null)).checked).toBe(0);
  });
});

describe("scenario helpers", () => {
  it("ISO arithmetic without the wall clock", () => {
    expect(isoFromMs(0)).toBe("1970-01-01T00:00:00.000Z");
    expect(isoPlusMs("2026-12-06T03:00:00.000Z", 61_000)).toBe("2026-12-06T03:01:01.000Z");
    expect(isoPlusMs("2024-02-28T23:59:59.500+00:00", 1_000)).toBe("2024-02-29T00:00:00.500Z");
    expect(isoPlusMs("2026-12-06T08:30:00+05:30", 0)).toBe("2026-12-06T03:00:00.000Z");
    expect(isoPlusMs("2026-12-31T23:59:00Z", 120_000)).toBe("2027-01-01T00:01:00.000Z");
  });
  it("sheet set hash is sha256 of sorted ids joined by newlines", () => {
    expect(sheetSetHash(["b", "a"])).toBe(sha("a\nb"));
  });
  it("key changes apply to a copy", () => {
    const changed = applyChanges(base.items, [{ questionNo: 3, dropped: true }]);
    expect(changed[2]?.dropped).toBe(true);
    expect(base.items[2]?.dropped).toBeUndefined();
  });
});
