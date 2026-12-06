import { setTimeout as sleep } from "node:timers/promises";
import { createHash } from "node:crypto";
import express from "express";
import { z } from "zod";
import { CandidateIdSchema, ShiftIdSchema, encodeSheet, simulatorsApi } from "@ph/contracts";
import { clock, initPlatform, loadConfig, logger } from "@ph/platform";
import { chance, makeAnswers, mulberry32, seedFrom } from "@ph/testkit";
import { filesToSend } from "./lib/hub-send.js";

// Scanning hub simulator: the active client of the scanning service. It builds sheet files from a seed, declares
// a manifest, uploads what is missing, and can break, truncate, repeat and resume on command. Its ledger is the
// outside record of what was really declared and sent (invariant 4).

const config = loadConfig();
initPlatform(config);
const port = config.PORT ?? 4104;
const scanningUrl = process.env["SCANNING_URL"] ?? "http://localhost:4005";
const apiKey = process.env["HUB_API_KEY"] ?? "dev-only-hub-key";

const UploadSchema = z.object({
  hubId: z.string().min(1),
  batchRef: z.string().min(1),
  shiftId: ShiftIdSchema,
  candidateIds: z.array(CandidateIdSchema).min(1),
  seed: z.number().int().default(1),
  unreadablePercent: z.number().min(0).max(100).default(0),
  corruptRefs: z.array(z.string()).default([]),
  /** the first N sheet files are corrupt */
  corruptFirst: z.number().int().min(0).default(0),
  /** stop after this fraction (0 to 1) of the batch is stored; the connection "breaks" */
  breakAfter: z.number().gt(0).max(1).optional(),
  /** send one file cut short (at the break point, or in the middle of the batch) */
  truncateOne: z.boolean().optional(),
  concurrency: z.number().int().min(1).max(32).default(4),
  /** send every file of the batch, not only what scanning reports missing (the "same batch twice" fault) */
  resendAll: z.boolean().default(false),
  slowMs: z.number().int().min(0).optional(),
  paddingBytes: z.number().int().min(0).default(1024),
});
type UploadRequest = z.infer<typeof UploadSchema>;

const ResumeSchema = z.object({ hubId: z.string().min(1), batchRef: z.string().min(1) });
const FaultsSchema = z.object({
  breakAfter: z.number().gt(0).max(1).optional(),
  truncateOne: z.boolean().optional(),
  slowMs: z.number().int().min(0).optional(),
}).strict();

interface SheetFile {
  sheetRef: string;
  bytes: Buffer;
  sha256: string;
}
interface Plan {
  request: UploadRequest;
  files: SheetFile[];
  declared: boolean;
  truncatedDone: boolean;
}
type LedgerEntry = simulatorsApi.HubLedgerEntry;

const plans = new Map<string, Plan>();
const ledger: LedgerEntry[] = [];
let faults: z.infer<typeof FaultsSchema> = {};

function note(file: SheetFile, batchRef: string, outcome: LedgerEntry["outcome"], httpStatus: number | null): void {
  ledger.push({
    seq: ledger.length + 1, batchRef, sheetRef: file.sheetRef, sha256: file.sha256, outcome, size: file.bytes.length, httpStatus, at: clock.iso(),
  });
}

// ---------- building the files ----------

function sheetRefOf(batchRef: string, i: number): string {
  return `${batchRef}-${String(i + 1).padStart(5, "0")}`;
}

function buildFile(req: UploadRequest, i: number, rng: () => number): SheetFile {
  const candidateId = req.candidateIds[i] as string;
  const sheetRef = sheetRefOf(req.batchRef, i);
  let marks = makeAnswers(req.seed, candidateId, req.shiftId);
  let lowConfidence: number[] = [];
  if (chance(rng, req.unreadablePercent)) {
    const at = Math.floor(rng() * 150);
    marks = `${marks.slice(0, at)}?${marks.slice(at + 1)}`;
    lowConfidence = [at + 1];
  }
  let bytes = encodeSheet({ candidateId, shiftId: req.shiftId, marks, lowConfidence, paddingBytes: req.paddingBytes });
  if (req.corruptRefs.includes(sheetRef) || i < req.corruptFirst) {
    bytes = Buffer.concat([Buffer.from("XX"), bytes.subarray(2)]);
  }
  return { sheetRef, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function buildPlan(req: UploadRequest): Plan {
  const rng = mulberry32(seedFrom(req.seed, "hub", req.hubId, req.batchRef));
  const files = req.candidateIds.map((_, i) => buildFile(req, i, rng));
  return { request: req, files, declared: false, truncatedDone: false };
}

// ---------- talking to scanning ----------

async function api(method: string, path: string, body?: unknown, raw?: Buffer): Promise<{ status: number; headers: Headers; json: unknown }> {
  const headers: Record<string, string> = { "x-api-key": apiKey };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (raw) headers["content-type"] = "application/octet-stream";
  const init: RequestInit = { method, headers, signal: AbortSignal.timeout(30_000) };
  if (body !== undefined) init.body = JSON.stringify(body);
  if (raw) init.body = new Uint8Array(raw);
  const res = await fetch(`${scanningUrl}${path}`, init);
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text === "" ? null : (JSON.parse(text) as unknown) };
}

interface Created {
  batchId: string;
  missing: string[];
}

async function declare(plan: Plan): Promise<Created> {
  const r = plan.request;
  const manifest = plan.files.map((f) => ({ sheetRef: f.sheetRef, sha256: f.sha256, size: f.bytes.length }));
  const res = await api("POST", "/hub/batches", { hubId: r.hubId, batchRef: r.batchRef, shiftId: r.shiftId, manifest });
  if (res.status !== 200 && res.status !== 201) throw new HubError(res.status, res.json);
  if (!plan.declared) {
    plan.declared = true;
    for (const f of plan.files) note(f, r.batchRef, "declared", null);
  }
  return res.json as Created;
}

class HubError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(`scanning answered ${status}`);
  }
}

/** One file, honouring 503 Retry-After with jitter. Returns the final status. */
async function sendFile(plan: Plan, batchId: string, file: SheetFile, cutShort: boolean): Promise<number> {
  const bytes = cutShort ? file.bytes.subarray(0, Math.floor(file.bytes.length / 2)) : file.bytes;
  for (let attempt = 0; attempt < 30; attempt++) {
    const res = await api("PUT", `/hub/batches/${batchId}/sheets/${encodeURIComponent(file.sheetRef)}`, undefined, Buffer.from(bytes)).catch(() => null);
    if (res === null) {
      await sleep(200 + Math.floor(Math.random() * 300));
      continue;
    }
    if (res.status === 503) {
      note(file, plan.request.batchRef, "retry", 503);
      const wait = Number(res.headers.get("retry-after") ?? "2");
      await sleep(wait * 1000 * (0.5 + Math.random()));
      continue;
    }
    note(file, plan.request.batchRef, cutShort ? "truncated" : res.status < 300 ? "sent" : "rejected", res.status);
    return res.status;
  }
  throw new Error(`gave up on ${file.sheetRef}`);
}

interface Summary {
  batchId: string;
  status: string;
  expected: number;
  stored: number;
  missing: string[];
  rejected: { sheetRef: string; reason: string }[];
  broken: boolean;
  sent: number;
  truncated: number;
}

async function runPlan(plan: Plan, override: { breakAfter?: number | null; truncateOne?: boolean; slowMs?: number; resendAll?: boolean }): Promise<Summary> {
  const req = plan.request;
  const created = await declare(plan);
  const todo = filesToSend(plan.files, created.missing, override.resendAll ?? false);
  // null means "do not break" (a resume); undefined means "use the request, then the fault switch"
  const breakAfter = override.breakAfter === null ? undefined : (override.breakAfter ?? req.breakAfter ?? faults.breakAfter);
  const truncate = override.truncateOne ?? req.truncateOne ?? faults.truncateOne ?? false;
  const slowMs = override.slowMs ?? req.slowMs ?? faults.slowMs ?? 0;
  const alreadyStored = plan.files.length - todo.length;
  const limit = breakAfter === undefined ? todo.length : Math.max(0, Math.ceil(plan.files.length * breakAfter) - alreadyStored);
  const cutRef = truncate && !plan.truncatedDone ? todo[Math.max(0, Math.min(limit, todo.length) - 1)]?.sheetRef : undefined;
  const counts = { sent: 0, truncated: 0, next: 0 };
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = counts.next++;
      const file = todo[i];
      if (!file || i >= limit) return;
      if (slowMs > 0) await sleep(slowMs);
      const cut = file.sheetRef === cutRef;
      await sendFile(plan, created.batchId, file, cut);
      if (cut) counts.truncated++;
      else counts.sent++;
    }
  };
  await Promise.all(Array.from({ length: req.concurrency }, () => worker()));
  if (cutRef) plan.truncatedDone = true;
  const broken = limit < todo.length;
  if (broken) for (const f of todo.slice(limit)) note(f, req.batchRef, "broken", null);
  const view = (await api("GET", `/hub/batches/${created.batchId}`)).json as Omit<Summary, "batchId" | "broken" | "sent" | "truncated">;
  return { batchId: created.batchId, ...view, broken, sent: counts.sent, truncated: counts.truncated };
}

// ---------- HTTP ----------

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: config.SERVICE_NAME });
});

function samePlan(a: UploadRequest, b: UploadRequest): boolean {
  return JSON.stringify([a.hubId, a.batchRef, a.shiftId, a.candidateIds, a.seed, a.unreadablePercent, a.corruptRefs, a.corruptFirst, a.paddingBytes]) ===
    JSON.stringify([b.hubId, b.batchRef, b.shiftId, b.candidateIds, b.seed, b.unreadablePercent, b.corruptRefs, b.corruptFirst, b.paddingBytes]);
}

function respondError(res: express.Response, err: unknown): void {
  if (err instanceof HubError) {
    res.status(err.status).json({ upstreamStatus: err.status, upstream: err.body });
    return;
  }
  logger.error({ err: err instanceof Error ? err.message : "unknown" }, "hub run failed");
  res.status(500).json({ error: { code: "HUB_FAILED", message: "hub run failed" } });
}

// Calling upload again for the same batch is the "same batch twice" case; two calls at once make it concurrent.
app.post("/control/hub/upload", async (req, res) => {
  const parsed = UploadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: "VALIDATION", message: parsed.error.message } });
    return;
  }
  const key = `${parsed.data.hubId}/${parsed.data.batchRef}`;
  const known = plans.get(key);
  const plan = known && samePlan(known.request, parsed.data) ? known : buildPlan(parsed.data);
  plans.set(key, plan);
  try {
    res.json(await runPlan(plan, parsed.data));
  } catch (err) {
    respondError(res, err);
  }
});

app.post("/control/hub/resume", async (req, res) => {
  const parsed = ResumeSchema.safeParse(req.body);
  const plan = parsed.success ? plans.get(`${parsed.data.hubId}/${parsed.data.batchRef}`) : undefined;
  if (!plan) {
    res.status(404).json({ error: { code: "NO_SUCH_BATCH", message: "this hub never started that batch" } });
    return;
  }
  try {
    res.json(await runPlan(plan, { breakAfter: null, truncateOne: false }));
  } catch (err) {
    respondError(res, err);
  }
});

app.get("/control/ledger", (_req, res) => {
  res.json({ items: ledger });
});

app.get("/control/faults", (_req, res) => {
  res.json(faults);
});

app.put("/control/faults", (req, res) => {
  const parsed = FaultsSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: { code: "VALIDATION", message: parsed.error.message } });
    return;
  }
  faults = parsed.data;
  res.json(faults);
});

app.post("/control/reset", (_req, res) => {
  plans.clear();
  ledger.length = 0;
  faults = {};
  res.json({ reset: true });
});

app.listen(port, () => logger.info({ port }, "sim-hub listening"));
