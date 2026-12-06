// The steps scenarios and the demo seed share, each through the documented HTTP contract
// and parsed with the @ph/contracts schemas (a different shape is an error, not a guess).
// Everything a step seeds is written to ctx.world, so the outside checks compare the
// system with what the runner did, not with what the system says it did.
import {
  AcceptedSchema, admitcardApi, allocationApi, paymentsApi, registrationApi, scanningApi, scoringApi,
} from "@ph/contracts";
import { assignmentHash, makeApplicant, makeKey } from "@ph/testkit";
import type { Applicant, ApplicantOptions, CentreInput, KeyItem, ShiftId } from "@ph/testkit";
import { z } from "zod";
import { HttpStatusError } from "../../clients/http.js";
import type { Ctx } from "../../scenario.js";
import { rememberCentres } from "../../world.js";
import { pool, waitStable } from "./util.js";

export type Order = z.infer<typeof paymentsApi.OrderViewSchema>;
export type PayResult = z.infer<typeof paymentsApi.PayResponseSchema>;
export type RunView = z.infer<typeof allocationApi.RunViewSchema>;
export type Assignment = z.infer<typeof allocationApi.AssignmentExportItemSchema>;
export type Revision = z.infer<typeof scoringApi.RevisionSummarySchema>;

export const SHIFTS: ShiftId[] = ["S1", "S2", "S3"];
export const APPLY_CONCURRENCY = 16;

export interface Registered { candidateId: string; applicant: Applicant; index: number }

// ---------- registration and payments ----------

// Applicant i of a scenario is the same person on every run with the same seed.
export interface RegisterOptions extends ApplicantOptions {
  concurrency?: number;
  from?: number;                                       // index of the first applicant (default 1)
  override?: (i: number, a: Applicant) => Applicant;
}

// Idempotency-Key for applicant i of a scenario: the same on every retry and every run with the same seed,
// so a retried POST is the same request. Registration takes 8 to 100 of letters, digits and . _ : -.
export function applicationKey(tag: string, seed: number, index: number): string {
  return `runner.${tag}.s${seed}.a${index}`;
}

export async function registerApplicants(ctx: Ctx, tag: string, count: number, opts: RegisterOptions = {}): Promise<Registered[]> {
  ctx.world.inputEpoch++;
  const from = opts.from ?? 1;
  const people = Array.from({ length: count }, (_, k) => {
    const a = makeApplicant(ctx.rng, from + k, opts);
    return opts.override ? opts.override(from + k, a) : a;
  });
  const out = await pool(people, opts.concurrency ?? APPLY_CONCURRENCY, async (applicant, k) => {
    const body = registrationApi.CreateApplicationRequestSchema.parse(applicant);
    const res = registrationApi.CreateApplicationResponseSchema.parse(await ctx.api.registration.apply(body, applicationKey(tag, ctx.seed, from + k)));
    return { candidateId: res.candidateId, applicant, index: from + k };
  });
  for (const r of out) ctx.world.applicants[r.candidateId] = { dob: r.applicant.dob, needs: r.applicant.needs, feeCategory: r.applicant.feeCategory };
  ctx.log("applicants registered", { tag, count });
  return out;
}

// How long the events of a bulk registration may take to drain. Registration confirms 15 to 40 applications a
// second on the laptop stack once the applies stop, and about 8 a second while they run (G1-lite, seed 1), so the
// wait scales with the count (60 ms each) and never drops below the configured quiesce timeout.
export const registrationDrainMs = (count: number): number => count * 60;

export async function waitConfirmed(ctx: Ctx, ids: readonly string[], timeoutMs = 300_000): Promise<void> {
  const pending = new Set(ids);
  await ctx.waitFor(async () => {
    await pool([...pending], APPLY_CONCURRENCY, async (id) => {
      const app = registrationApi.MyApplicationSchema.parse(await ctx.api.registration.myApplication({ token: ctx.tokens.candidate(id) }));
      if (app.status === "confirmed") pending.delete(id);
    });
    return pending.size === 0;
  }, timeoutMs, `${pending.size} applications confirmed`);
}

export async function examOrder(ctx: Ctx, candidateId: string, timeoutMs = 60_000): Promise<Order> {
  return ctx.waitFor(async () => {
    const res = paymentsApi.MyOrdersResponseSchema.parse(await ctx.api.payments.myOrders({ token: ctx.tokens.candidate(candidateId) }));
    const fees = res.orders.filter((o) => o.purpose === "exam_fee");
    if (fees.length > 1) throw new Error(`${candidateId} has ${fees.length} exam fee orders, expected exactly one`);
    return fees[0];
  }, timeoutMs, `exam fee order of ${candidateId}`);
}

export async function orderOf(ctx: Ctx, orderId: string): Promise<Order> {
  return paymentsApi.OrderViewSchema.parse(await ctx.api.payments.order(orderId));
}

export async function payAs(ctx: Ctx, candidateId: string, orderId: string): Promise<PayResult> {
  return paymentsApi.PayResponseSchema.parse(await ctx.api.payments.pay(orderId, { token: ctx.tokens.candidate(candidateId), timeoutMs: 30_000 }));
}

// Gateway fault switches (PLAN.md H). PUT replaces the whole fault config.
export async function gatewayFaults(ctx: Ctx, faults: Record<string, unknown>): Promise<void> {
  await ctx.sims.gateway.setFaults(faults);
}

export async function waitPaid(ctx: Ctx, orderIds: readonly string[], timeoutMs = 120_000): Promise<void> {
  const pending = new Set(orderIds);
  await ctx.waitFor(async () => {
    await pool([...pending], APPLY_CONCURRENCY, async (id) => { if ((await orderOf(ctx, id)).status === "paid") pending.delete(id); });
    return pending.size === 0;
  }, timeoutMs, `${pending.size} orders paid`);
}

// ---------- allocation and admit cards ----------

export async function seedCentres(ctx: Ctx, centres: CentreInput[]): Promise<void> {
  ctx.world.inputEpoch++;
  await ctx.api.allocation.putCentres(allocationApi.PutCentresRequestSchema.parse({ centres }).centres);
  rememberCentres(ctx.world, centres);
}

export async function activeAssignments(ctx: Ctx): Promise<Assignment[]> {
  return z.array(allocationApi.AssignmentExportItemSchema).parse(await ctx.api.allocation.assignments({ status: "active" }));
}

// One full run: start, wait until it completes, hash the export ourselves, remember both hashes.
export async function runAllocation(ctx: Ctx, timeoutMs = 600_000): Promise<{ run: RunView; exportHash: string }> {
  const { runId } = AcceptedSchema.parse(await ctx.api.allocation.startRun(ctx.seed));
  const run = await ctx.waitFor(async () => {
    const r = allocationApi.RunViewSchema.parse(await ctx.api.allocation.run(runId));
    if (r.status === "failed") throw new Error(`allocation run ${runId} failed`);
    return r.status === "completed" ? r : null;
  }, timeoutMs, `allocation run ${runId}`);
  const exportHash = assignmentHash(await activeAssignments(ctx));
  ctx.world.allocationRuns.push({ runId, kind: "full", storedHash: run.resultHash ?? "", exportHash, inputEpoch: ctx.world.inputEpoch, ...(run.inputHash ? { inputHash: run.inputHash } : {}) });
  return { run, exportHash };
}

export async function startCardRun(ctx: Ctx): Promise<string> {
  return AcceptedSchema.parse(await ctx.api.admitcard.startRun()).runId;
}

export async function cardRun(ctx: Ctx, runId: string): Promise<z.infer<typeof admitcardApi.CardRunViewSchema>> {
  return admitcardApi.CardRunViewSchema.parse(await ctx.api.admitcard.run(runId));
}

export async function waitCardRun(ctx: Ctx, runId: string, timeoutMs = 900_000): Promise<z.infer<typeof admitcardApi.CardRunViewSchema>> {
  return ctx.waitFor(async () => {
    const r = await cardRun(ctx, runId);
    return r.status === "completed" && r.pending === 0 ? r : null;
  }, timeoutMs, `admit card run ${runId}`);
}

// ---------- keys ----------

async function latestKeyVersion(ctx: Ctx, shiftId: ShiftId): Promise<number> {
  const keys = scoringApi.KeysResponseSchema.parse(await ctx.api.scoring.keys(shiftId));
  if (keys.versions.length === 0) throw new Error(`no key version for ${shiftId} after publishing`);
  return Math.max(...keys.versions.map((v) => v.keyVersion));
}

// The provisional key is makeKey(seed, shift): the runner owns the content; scoring only numbers it.
export async function publishProvisionalKeys(ctx: Ctx, shifts: readonly ShiftId[] = SHIFTS): Promise<void> {
  for (const shiftId of shifts) {
    const key = makeKey(ctx.seed, shiftId);
    await ctx.api.scoring.putProvisionalKey(shiftId, { items: key.items.map((i) => ({ questionNo: i.questionNo, accepted: i.accepted })), marking: key.marking });
    ctx.world.keys.push({ shiftId, keyVersion: await latestKeyVersion(ctx, shiftId), items: key.items, marking: key.marking, final: false });
  }
}

export interface KeyChangeInput { questionNo: number; accepted?: string[]; dropped?: boolean }

export function applyChanges(items: readonly KeyItem[], changes: readonly KeyChangeInput[]): KeyItem[] {
  return items.map((it) => {
    const c = changes.find((x) => x.questionNo === it.questionNo);
    if (!c) return { ...it };
    return { questionNo: it.questionNo, accepted: c.accepted ?? it.accepted, ...(c.dropped ?? it.dropped ? { dropped: true } : {}) };
  });
}

export async function reviseKey(ctx: Ctx, shiftId: ShiftId, changes: KeyChangeInput[], final: boolean, reason: string): Promise<number> {
  const prev = [...ctx.world.keys].reverse().find((k) => k.shiftId === shiftId);
  if (!prev) throw new Error(`no earlier key for ${shiftId} in ctx.world`);
  // baseVersion guards against a double submit creating two versions (audit B1); extra fields are ignored by the contract schema.
  await ctx.api.scoring.reviseKey(shiftId, { reason, final, changes, baseVersion: prev.keyVersion } as Parameters<typeof ctx.api.scoring.reviseKey>[1]);
  const keyVersion = await latestKeyVersion(ctx, shiftId);
  if (keyVersion === prev.keyVersion) throw new Error(`key revision for ${shiftId} did not create a new version`);
  ctx.world.keys.push({ shiftId, keyVersion, items: applyChanges(prev.items, changes), marking: prev.marking, final });
  return keyVersion;
}

// ---------- scanning ----------

// breakAfter: fraction of the batch (0 to 1) after which the hub stops, as the hub simulator takes it.
export interface UploadSpec { hubId: string; batchRef: string; shiftId: ShiftId; candidateIds: string[]; breakAfter?: number; unreadablePercent?: number; corruptRefs?: string[]; concurrency?: number; resendAll?: boolean }

export async function hubUpload(ctx: Ctx, spec: UploadSpec): Promise<void> {
  await ctx.sims.hub.upload({ ...spec, seed: ctx.seed });
}

// Until the hub's ledger stops growing: the upload (or the break) is over.
export async function waitHubIdle(ctx: Ctx, timeoutMs = 300_000): Promise<number> {
  return waitStable(async () => z.object({ items: z.array(z.unknown()) }).parse(await ctx.sims.hub.ledger()).items.length, "hub ledger", timeoutMs);
}

export async function findBatch(ctx: Ctx, hubId: string, batchRef: string): Promise<z.infer<typeof scanningApi.AdminBatchItemSchema> | undefined> {
  const items = scanningApi.AdminBatchesResponseSchema.parse(await ctx.api.scanning.batches()).items;
  return items.find((b) => b.hubId === hubId && b.batchRef === batchRef);
}

export async function waitBatchComplete(ctx: Ctx, hubId: string, batchRef: string, timeoutMs = 300_000): Promise<void> {
  await ctx.waitFor(async () => {
    const b = await findBatch(ctx, hubId, batchRef);
    return b !== undefined && b.status === "complete" && b.stored === b.expected;
  }, timeoutMs, `batch ${batchRef} complete`);
}

export interface AttendanceRecord { candidateId: string; shiftId: ShiftId; status: "present" | "absent"; recordedAt: string }

// Centres post attendance with their API key (the controller token is sent too).
export async function postAttendance(ctx: Ctx, centreId: string, records: AttendanceRecord[]): Promise<void> {
  for (let i = 0; i < records.length; i += 500) {
    const body = scanningApi.AttendanceRequestSchema.parse({ records: records.slice(i, i + 500) });
    await ctx.api.scanning.http.post(`/centres/${encodeURIComponent(centreId)}/attendance`, body, { headers: { "x-api-key": ctx.config.centreApiKey } });
  }
}

const routeMissing = (err: unknown) => err instanceof HttpStatusError && err.status === 404 && JSON.stringify(err.body).includes("ROUTE_NOT_FOUND");

// Contract path first (TASKS.md HTTP API), then the path in the X2 decision text.
export async function closeIntake(ctx: Ctx, shiftId: ShiftId): Promise<void> {
  try {
    await ctx.api.scanning.http.post(`/admin/intake/${shiftId}/close`);
  } catch (err) {
    if (!routeMissing(err)) throw err;
    await ctx.api.scanning.http.post(`/admin/shifts/${shiftId}/intake/close`);
  }
}

export async function intakeView(ctx: Ctx, shiftId: ShiftId): Promise<z.infer<typeof scanningApi.IntakeViewSchema>> {
  return scanningApi.IntakeViewSchema.parse(await ctx.api.scanning.intake(shiftId));
}

// ---------- revisions ----------

export async function revisions(ctx: Ctx): Promise<Revision[]> {
  return scoringApi.RevisionsResponseSchema.parse(await ctx.api.scoring.revisions()).items;
}

// A draft of this kind that did not exist before `known` (built by the pipeline or on request).
export async function waitDraft(ctx: Ctx, kind: Revision["kind"], known: ReadonlySet<number>, timeoutMs: number): Promise<number> {
  const r = await ctx.waitFor(async () => (await revisions(ctx)).find((x) => x.kind === kind && !known.has(x.revisionNo)), timeoutMs, `a ${kind} draft revision`);
  ctx.world.revisions.push(r.revisionNo);
  if (kind !== "provisional") ctx.world.finalRevisions.push(r.revisionNo);
  return r.revisionNo;
}

export async function buildRevision(ctx: Ctx, kind: Revision["kind"], reason: string, timeoutMs = 300_000): Promise<number> {
  const known = new Set((await revisions(ctx)).map((r) => r.revisionNo));
  await ctx.api.scoring.buildRevision({ kind, reason });
  return waitDraft(ctx, kind, known, timeoutMs);
}

export async function approveRevision(ctx: Ctx, revisionNo: number, publishAt: string): Promise<void> {
  const res = await ctx.api.scoring.approve(revisionNo, publishAt);
  if (res.status < 200 || res.status >= 300) throw new Error(`approve revision ${revisionNo} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);
}
