// Demo seed (`runner seed --profile demo`, compose service `seed`): a small exam that has been
// through every minimum step, so each screen and the video have real data. 600 candidates in
// 3 districts, 6 centres, 3 shifts: applications, fees (10 payers meet a gateway timeout, 2 are
// declined and pay on a second attempt), allocation, admit cards, attendance, sheet upload,
// provisional keys and an approved provisional revision. Candidate C0000042, "Lakshmi Devi",
// pays through the gateway and the gateway sends her success callback twice (the video's
// duplicate callback). Staff demo logins are printed at the end.
import type { CentreInput } from "@ph/testkit";
import { uuidFrom } from "@ph/testkit";
import { z } from "zod";
import type { RunnerEnv } from "./env.js";
import { out } from "./log.js";
import { resetAll } from "./reset.js";
import { buildCtx } from "./scenario.js";
import type { Ctx } from "./scenario.js";
import {
  activeAssignments, approveRevision, buildRevision, closeIntake, examOrder, gatewayFaults, hubUpload, payAs, postAttendance,
  publishProvisionalKeys, registerApplicants, runAllocation, seedCentres, SHIFTS, startCardRun, waitBatchComplete, waitCardRun,
  waitConfirmed, waitHubIdle, waitPaid,
} from "./scenarios/lib/flows.js";
import type { Registered } from "./scenarios/lib/flows.js";
import { isoPlusMs, pool } from "./scenarios/lib/util.js";
import { formatSeconds, realNow } from "./time.js";

export const DEMO = { candidates: 600, districts: ["District 01", "District 02", "District 03"], centres: 6, timeouts: 10, declined: 2 };
export const LAKSHMI = { index: 42, candidateId: "C0000042", name: "Lakshmi Devi", dob: "1998-07-14" };

function demoCentres(ctx: Ctx): CentreInput[] {
  const cap = { general: 45, ground: 6, scribe: 3 };   // 6 centres x 3 shifts x 54 seats = 972 for 600 candidates
  return Array.from({ length: DEMO.centres }, (_, i) => {
    const district = DEMO.districts[i % DEMO.districts.length] as string;
    return { centreId: uuidFrom(ctx.rng), name: `Government Junior College ${i + 1}, ${district}`, address: `${i + 1} Main Road, ${district}`, district, shifts: { S1: { ...cap }, S2: { ...cap }, S3: { ...cap } } };
  });
}

// The first 42 one at a time, so applicant 42 gets candidate id C0000042 when ids are sequential.
async function applicants(ctx: Ctx): Promise<Registered[]> {
  const opts = {
    districts: DEMO.districts,
    override: (i: number, a: Registered["applicant"]) => (i === LAKSHMI.index ? { ...a, name: LAKSHMI.name, dob: LAKSHMI.dob, feeCategory: "general" as const } : a),
  };
  const head = await registerApplicants(ctx, "demo", LAKSHMI.index, { ...opts, concurrency: 1 });
  const tail = await registerApplicants(ctx, "demo", DEMO.candidates - LAKSHMI.index, { ...opts, from: LAKSHMI.index + 1 });
  return [...head, ...tail];
}

async function payFees(ctx: Ctx, people: readonly Registered[], lakshmi: Registered): Promise<number> {
  const payers = people.filter((p) => p.applicant.feeCategory === "general");
  const orders = await pool(payers, 16, async (p) => ({ p, orderId: (await examOrder(ctx, p.candidateId)).orderId }));
  const byId = new Map(orders.map((o) => [o.p.candidateId, o.orderId]));
  const pay = (p: Registered) => payAs(ctx, p.candidateId, byId.get(p.candidateId) as string);
  await gatewayFaults(ctx, { callbackCopies: 2 });
  await pay(lakshmi);
  const others = payers.filter((p) => p.candidateId !== lakshmi.candidateId);
  for (const p of others.slice(0, DEMO.declined)) {
    await gatewayFaults(ctx, { declineNext: 1 });
    await pay(p);
    await gatewayFaults(ctx, {});
    await pay(p);
  }
  for (const p of others.slice(DEMO.declined, DEMO.declined + DEMO.timeouts)) {
    await gatewayFaults(ctx, { timeoutNext: 1 });
    await pay(p);
  }
  await gatewayFaults(ctx, {});
  await pool(others.slice(DEMO.declined + DEMO.timeouts), 10, pay);
  await ctx.clock.advance(10 * 60_000);   // lets the reconciler settle the timed-out attempts
  await waitPaid(ctx, orders.map((o) => o.orderId));
  return orders.length;
}

async function scanAll(ctx: Ctx): Promise<number> {
  const seats = await activeAssignments(ctx);
  const now = (await ctx.clock.now()).now;
  const byCentre = new Map<string, typeof seats>();
  for (const s of seats) byCentre.set(s.centreId, [...(byCentre.get(s.centreId) ?? []), s]);
  for (const [centreId, rows] of byCentre) {
    await postAttendance(ctx, centreId, rows.map((r) => ({ candidateId: r.candidateId, shiftId: r.shiftId, status: "present" as const, recordedAt: now })));
  }
  for (const [i, shiftId] of SHIFTS.entries()) {
    const spec = { hubId: `hub-0${i + 1}`, batchRef: `DEMO-${shiftId}`, shiftId, candidateIds: seats.filter((s) => s.shiftId === shiftId).map((s) => s.candidateId) };
    if (spec.candidateIds.length === 0) continue;
    await hubUpload(ctx, spec);
    await waitHubIdle(ctx);
    await waitBatchComplete(ctx, spec.hubId, spec.batchRef);
  }
  return seats.length;
}

const StaffSchema = z.union([
  z.array(z.object({ username: z.string(), password: z.string(), role: z.string() }).loose()),
  z.record(z.string(), z.object({ password: z.string(), role: z.string() }).loose()),
]);

async function staffLogins(env: RunnerEnv): Promise<string[]> {
  if (!env.config.staffUsers) return ["  staff logins: STAFF_USERS is not set for the seed; see registration's STAFF_USERS in docker-compose.yml"];
  const parsed = StaffSchema.parse(JSON.parse(env.config.staffUsers));
  const users = Array.isArray(parsed) ? parsed : Object.entries(parsed).map(([username, u]) => ({ username, ...u }));
  const lines: string[] = [];
  for (const u of users) {
    const res = await env.api.registration.http.request("POST", "/auth/login", { token: null, body: { username: u.username, password: u.password } }).catch(() => null);
    lines.push(`  ${u.role.padEnd(11)} ${u.username.padEnd(16)} ${u.password.padEnd(24)} ${res?.status === 200 ? "login ok" : `login answered ${res?.status ?? "nothing"}`}`);
  }
  return lines;
}

function step(name: string, start: number): void {
  out(`  ${formatSeconds(realNow() - start).padStart(7)}  ${name}`);
}

export async function seedDemo(env: RunnerEnv, seed: number): Promise<number> {
  const start = realNow();
  const ctx = buildCtx(env, await env.chaos(), seed, "small", 0);
  out(`ParikshaHub demo seed   seed ${seed}   ${DEMO.candidates} candidates, ${DEMO.centres} centres, ${DEMO.districts.length} districts, 3 shifts`);
  await env.quiesce();
  const reset = await resetAll(env.api, env.sims, seed);
  if (reset.failed.length > 0) throw new Error(`reset failed: ${reset.failed.map((f) => `${f.name} (${f.reason})`).join("; ")}`);
  await env.api.registration.setFaults({});
  await gatewayFaults(ctx, {});
  await seedCentres(ctx, demoCentres(ctx));
  const people = await applicants(ctx);
  const lakshmi = people.find((p) => p.index === LAKSHMI.index) as Registered;
  step(`${people.length} applications (applicant 42 is ${lakshmi.candidateId})`, start);
  const paid = await payFees(ctx, people, lakshmi);
  await ctx.quiesce();
  await waitConfirmed(ctx, people.map((p) => p.candidateId));
  step(`${paid} fees paid through the gateway (${DEMO.timeouts} timeouts, ${DEMO.declined} declined then paid, duplicate callback for ${lakshmi.candidateId}), the rest waived`, start);
  const { run } = await runAllocation(ctx);
  await ctx.quiesce();
  step(`allocation: ${run.assigned} seated, ${run.unplaced} unplaced`, start);
  const cards = await waitCardRun(ctx, await startCardRun(ctx));
  step(`admit cards: ${cards.done} issued`, start);
  await publishProvisionalKeys(ctx, SHIFTS);
  const scanned = await scanAll(ctx);
  await ctx.quiesce();
  step(`attendance and ${scanned} answer sheets uploaded, provisional keys published`, start);
  for (const shiftId of SHIFTS) await closeIntake(ctx, shiftId);
  await ctx.quiesce();
  const revisionNo = await buildRevision(ctx, "provisional", "Provisional result on the provisional keys");
  const publishAt = isoPlusMs((await ctx.clock.now()).now, 65_000);
  await approveRevision(ctx, revisionNo, publishAt);
  step(`provisional revision ${revisionNo} approved, goes live at ${publishAt}`, start);
  if (lakshmi.candidateId !== LAKSHMI.candidateId) out(`  note: candidate ids are not sequential here; ${LAKSHMI.name} is ${lakshmi.candidateId}, not ${LAKSHMI.candidateId}`);
  out(`\n  Demo candidate: ${LAKSHMI.name}, ${lakshmi.candidateId}, date of birth ${LAKSHMI.dob} (log in with candidate id and date of birth)`);
  out("  Staff demo logins (demo values from docker-compose.yml):");
  for (const line of await staffLogins(env)) out(line);
  out(`\n  Seed finished in ${formatSeconds(realNow() - start)}.`);
  return 0;
}
