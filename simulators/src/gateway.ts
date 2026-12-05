// Payment gateway simulator (PLAN H). In memory only: a restart forgets everything, like a real test gateway.
import { createHash, createHmac } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import { badRequest, clock, every, HttpError, initPlatform, loadConfig, logger, notFound, withTrace, type Config } from "@ph/platform";
import { controlRouter, createSimApp, finishSimApp } from "./lib/app.js";
import { loadSimEnv } from "./lib/env.js";
import { simulatorsApi } from "@ph/contracts";
import { hashUnit } from "./lib/hash.js";
import { createLedger } from "./lib/ledger.js";

type GatewayFaults = simulatorsApi.GatewayFaults;
const { GatewayFaultsSchema } = simulatorsApi;
type LedgerInput = Omit<simulatorsApi.GatewayLedgerEntry, "seq">;

interface Txn {
  attemptRef: string;
  orderRef: string;
  amountPaise: number;
  outcome: "succeeded" | "failed";
  gatewayTxnId: string | null;
  refundRef: string | null;
}

interface RefundRecord {
  refundRef: string;
  attemptRef: string;
  amountPaise: number;
  gatewayRefundId: string;
}

interface QueuedCallback {
  url: string;
  body: string;
  signature: string;
  traceId: string;
  /** business time (clock.now) when this copy may be sent */
  dueAtMs: number;
  /** real time of the next try after a failed delivery */
  nextTryRealMs: number;
  tries: number;
  eventId: string;
}

const PaymentRequestSchema = z.object({
  attemptRef: z.string().min(1),
  orderRef: z.string().min(1),
  amountPaise: z.number().int().positive(),
  callbackUrl: z.url(),
});

const RefundRequestSchema = z.object({
  refundRef: z.string().min(1),
  attemptRef: z.string().min(1),
  amountPaise: z.number().int().positive(),
});

const MAX_CALLBACK_TRIES = 30;
const CALLBACK_RETRY_REAL_MS = 1000;
const SILENT_HOLD_REAL_MS = 60_000;

const ledger = createLedger<LedgerInput>();
const txns = new Map<string, Txn>();
const refunds = new Map<string, RefundRecord>();
let queue: QueuedCallback[] = [];
let faults: GatewayFaults = GatewayFaultsSchema.parse({});

function resetState(seed: number | undefined): void {
  ledger.reset();
  txns.clear();
  refunds.clear();
  queue = [];
  faults = GatewayFaultsSchema.parse(seed === undefined ? {} : { seed });
}

function requireUp(): void {
  if (faults.down) throw new HttpError(503, "GATEWAY_DOWN", "the gateway is down");
}

function decideOutcome(attemptRef: string): "succeeded" | "failed" {
  if (faults.declineNext > 0) {
    faults.declineNext -= 1;
    return "failed";
  }
  if (faults.failRate > 0 && hashUnit(faults.seed, attemptRef) * 100 < faults.failRate) return "failed";
  return "succeeded";
}

const shortHash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 20);

function queueCallbacks(txn: Txn, callbackUrl: string, traceId: string, secret: string): void {
  const eventId = `evt_${shortHash(`${txn.attemptRef}:${txn.outcome}`)}`;
  const body = JSON.stringify({
    eventId,
    attemptRef: txn.attemptRef,
    orderRef: txn.orderRef,
    status: txn.outcome,
    amountPaise: txn.amountPaise,
    gatewayTxnId: txn.gatewayTxnId,
  });
  const signature = createHmac("sha256", secret).update(body).digest("hex");
  const base = clock.now().getTime();
  for (let i = 0; i < faults.callbackCopies; i += 1) {
    queue.push({ url: callbackUrl, body, signature, traceId, dueAtMs: base + (faults.callbackDelaysMs[i] ?? 0), nextTryRealMs: 0, tries: 0, eventId });
  }
}

function view(txn: Txn): Record<string, unknown> {
  return { attemptRef: txn.attemptRef, orderRef: txn.orderRef, status: txn.outcome, amountPaise: txn.amountPaise, gatewayTxnId: txn.gatewayTxnId };
}

/** A request the gateway "processes but never answers": the work is done and recorded, the caller waits until its own timeout. */
function staySilentOn(res: Response): void {
  const timer = setTimeout(() => res.destroy(), SILENT_HOLD_REAL_MS);
  timer.unref();
  res.on("close", () => clearTimeout(timer));
}

function createPayment(req: Request, res: Response, secret: string): void {
  requireUp();
  const body = PaymentRequestSchema.parse(req.body);
  const existing = txns.get(body.attemptRef);
  if (existing) {
    // Idempotent on attemptRef: a repeat gets the recorded result and never a second charge.
    if (existing.orderRef !== body.orderRef || existing.amountPaise !== body.amountPaise) {
      throw new HttpError(409, "IDEMPOTENCY_MISMATCH", "attemptRef was used with different details");
    }
    res.json(view(existing));
    return;
  }
  const outcome = decideOutcome(body.attemptRef);
  const txn: Txn = {
    attemptRef: body.attemptRef,
    orderRef: body.orderRef,
    amountPaise: body.amountPaise,
    outcome,
    gatewayTxnId: outcome === "succeeded" ? `gtx_${shortHash(body.attemptRef)}` : null,
    refundRef: null,
  };
  txns.set(txn.attemptRef, txn);
  ledger.add({
    kind: "charge", attemptRef: txn.attemptRef, orderRef: txn.orderRef, gatewayTxnId: txn.gatewayTxnId, refundOf: null,
    amountPaise: txn.amountPaise, status: outcome, refundRef: null, at: clock.iso(),
  });
  queueCallbacks(txn, body.callbackUrl, String(res.getHeader("x-trace-id") ?? ""), secret);
  logger.info({ attemptRef: txn.attemptRef, outcome }, "payment processed");
  if (faults.timeoutNext > 0) {
    faults.timeoutNext -= 1;
    staySilentOn(res);
    return;
  }
  res.json(view(txn));
}

function readPayment(req: Request, res: Response): void {
  requireUp();
  const txn = txns.get(String(req.params["attemptRef"]));
  if (!txn) throw notFound("PAYMENT_NOT_FOUND", "no payment with this reference");
  const q = faults.statusQuery;
  if (q.count > 0 && q.mode !== "truth") {
    q.count -= 1;
    if (q.mode === "pending") {
      res.json({ ...view(txn), status: "pending", gatewayTxnId: null });
      return;
    }
    res.json({ ...view(txn), amountPaise: txn.amountPaise + 1 });
    return;
  }
  res.json(view(txn));
}

const refundView = (r: RefundRecord): Record<string, unknown> => ({
  refundRef: r.refundRef, gatewayRefundId: r.gatewayRefundId, status: "completed", amountPaise: r.amountPaise,
});

function createRefund(req: Request, res: Response): void {
  requireUp();
  const body = RefundRequestSchema.parse(req.body);
  const existing = refunds.get(body.refundRef);
  if (existing) {
    if (existing.attemptRef !== body.attemptRef || existing.amountPaise !== body.amountPaise) {
      throw new HttpError(409, "IDEMPOTENCY_MISMATCH", "refundRef was used with different details");
    }
    res.json(refundView(existing));
    return;
  }
  const txn = txns.get(body.attemptRef);
  if (!txn || txn.outcome !== "succeeded" || txn.gatewayTxnId === null) throw badRequest("NOT_REFUNDABLE", "the payment did not succeed");
  if (txn.refundRef !== null) throw new HttpError(409, "ALREADY_REFUNDED", "the payment was already refunded");
  if (body.amountPaise > txn.amountPaise) throw badRequest("REFUND_TOO_LARGE", "refund is larger than the charge");
  const record: RefundRecord = {
    refundRef: body.refundRef, attemptRef: body.attemptRef, amountPaise: body.amountPaise, gatewayRefundId: `grf_${shortHash(body.refundRef)}`,
  };
  refunds.set(record.refundRef, record);
  txn.refundRef = record.refundRef;
  ledger.add({
    kind: "refund", attemptRef: txn.attemptRef, orderRef: txn.orderRef, gatewayTxnId: record.gatewayRefundId, refundOf: txn.gatewayTxnId,
    amountPaise: record.amountPaise, status: "completed", refundRef: record.refundRef, at: clock.iso(),
  });
  logger.info({ refundRef: record.refundRef }, "refund processed");
  if (faults.refundTimeoutNext > 0) {
    faults.refundTimeoutNext -= 1;
    staySilentOn(res);
    return;
  }
  res.json(refundView(record));
}

function readRefund(req: Request, res: Response): void {
  requireUp();
  const record = refunds.get(String(req.params["refundRef"]));
  if (!record) throw notFound("REFUND_NOT_FOUND", "no refund with this reference");
  res.json(refundView(record));
}

async function deliver(item: QueuedCallback): Promise<"done" | "drop" | "retry"> {
  try {
    const res = await fetch(item.url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-gateway-signature": item.signature, "x-trace-id": item.traceId },
      body: item.body,
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) return "done";
    // A 4xx other than 429 means the receiver understood and refused: sending again will not change that.
    return res.status >= 400 && res.status < 500 && res.status !== 429 ? "drop" : "retry";
  } catch {
    return "retry";
  }
}

async function sendDueCallbacks(): Promise<void> {
  const businessNow = clock.now().getTime();
  const realNow = clock.realNow();
  const due = queue.filter((c) => c.dueAtMs <= businessNow && c.nextTryRealMs <= realNow);
  for (const item of due) {
    queue = queue.filter((c) => c !== item);
    const result = await withTrace(item.traceId.length > 0 ? item.traceId : crypto.randomUUID(), () => deliver(item));
    if (result === "retry" && item.tries + 1 < MAX_CALLBACK_TRIES) {
      queue.push({ ...item, tries: item.tries + 1, nextTryRealMs: clock.realNow() + CALLBACK_RETRY_REAL_MS });
    } else if (result !== "done") {
      logger.warn({ eventId: item.eventId, result }, "callback not delivered");
    }
  }
}

function build(config: Config): void {
  const secret = loadSimEnv().GATEWAY_CALLBACK_SECRET;
  const app = createSimApp(config);
  app.post("/gateway/payments", (req, res) => createPayment(req, res, secret));
  app.get("/gateway/payments/:attemptRef", readPayment);
  app.post("/gateway/refunds", createRefund);
  app.get("/gateway/refunds/:refundRef", readRefund);
  if (config.CONTROL_API) {
    app.use("/control", controlRouter({
      schema: GatewayFaultsSchema, getFaults: () => faults, setFaults: (next) => { faults = next; }, reset: resetState, ledger,
    }));
  }
  finishSimApp(app);
  every("gateway.callbacks", 250, sendDueCallbacks);
  const port = config.PORT ?? 4101;
  app.listen(port, () => logger.info({ port }, "listening"));
}

const config = loadConfig();
initPlatform(config);
build(config);
