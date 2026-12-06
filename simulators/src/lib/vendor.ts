// Shared core of the SMS and WhatsApp vendor simulators. In memory only: a restart forgets everything, like a vendor test account.
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Request, Response } from "express";
import { z, type ZodType } from "zod";
import { simulatorsApi } from "@ph/contracts";
import { clock, every, HttpError, initPlatform, loadConfig, logger, notFound, requireRole, withTrace, type Config } from "@ph/platform";
import { controlRouter, createSimApp, finishSimApp } from "./app.js";
import { hashUnit } from "./hash.js";
import { createLedger } from "./ledger.js";

type Channel = "sms" | "whatsapp";
type LedgerInput = Omit<simulatorsApi.MessageLedgerEntry, "seq">;

interface VendorFaults {
  seed: number;
  ratePerSecond: number;
  dropPercent: number;
  down: boolean;
  errorRate: number;
  slowMs: number;
  receiptDelayMs: number;
  receiptCallbacks: boolean;
}

/** What every vendor call carries besides its own content fields. candidateId and notificationId are reference metadata for the ledger. */
export const BaseMessageSchema = z.object({
  clientRef: z.string().min(1),
  to: z.string().min(1),
  candidateId: z.string().regex(/^C\d{7}$/),
  notificationId: z.string().min(1),
});

export interface VendorSpec<F extends VendorFaults> {
  channel: Channel;
  /** URL prefix of the business routes: `/sms` or `/whatsapp` */
  basePath: string;
  defaultPort: number;
  faultsSchema: ZodType<F>;
  /** validates the body of POST <basePath>/messages (must include BaseMessageSchema's fields) */
  bodySchema: ZodType<z.infer<typeof BaseMessageSchema>>;
}

interface Message {
  messageRef: string;
  clientRef: string;
  dropped: boolean;
  /** business time (clock.now) when the vendor counts it delivered */
  deliveredAtMs: number;
}

interface QueuedReceipt {
  clientRef: string;
  traceId: string;
  dueAtMs: number;
  nextTryRealMs: number;
  tries: number;
}

const VendorEnvSchema = z.object({
  NOTIFICATIONS_URL: z.string().min(1).default("http://localhost:4008"),
  VENDOR_RECEIPT_KEY: z.string().min(1).default("dev-only-vendor-key"),
});

const MAX_RECEIPT_TRIES = 30;
const RECEIPT_RETRY_REAL_MS = 1000;
const SECONDS_KEPT = 120;

const shortHash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

export function startVendorSim<F extends VendorFaults>(spec: VendorSpec<F>): void {
  const env = VendorEnvSchema.parse(process.env);
  const ledger = createLedger<LedgerInput>();
  const byRef = new Map<string, Message[]>();
  const attemptsByRef = new Map<string, number>();
  const acceptedPerSecond = new Map<number, number>();
  const callsPerSecond = new Map<number, number>();
  let receipts: QueuedReceipt[] = [];
  let faults: F = spec.faultsSchema.parse({});
  let rejected = 0;
  let maxAccepted = 0;
  let maxCalls = 0;

  const reset = (seed: number | undefined): void => {
    ledger.reset();
    byRef.clear();
    attemptsByRef.clear();
    acceptedPerSecond.clear();
    callsPerSecond.clear();
    receipts = [];
    rejected = 0;
    maxAccepted = 0;
    maxCalls = 0;
    faults = spec.faultsSchema.parse(seed === undefined ? {} : { seed });
  };

  /** Counts one call or one acceptance in the real second `second` and keeps the highest count seen. */
  const bump = (map: Map<number, number>, second: number): number => {
    const n = (map.get(second) ?? 0) + 1;
    map.set(second, n);
    map.delete(second - SECONDS_KEPT);
    return n;
  };

  const refuse = (res: Response, status: number, code: string, message: string): never => {
    if (status === 429) res.setHeader("Retry-After", "1");
    throw new HttpError(status, code, message);
  };

  async function send(req: Request, res: Response): Promise<void> {
    const body = spec.bodySchema.parse(req.body);
    if (faults.slowMs > 0) await sleep(faults.slowMs);
    const second = Math.floor(clock.realNow() / 1000);
    maxCalls = Math.max(maxCalls, bump(callsPerSecond, second));
    if (faults.down) refuse(res, 503, "VENDOR_DOWN", "the vendor is down");
    const attempt = (attemptsByRef.get(body.clientRef) ?? 0) + 1;
    attemptsByRef.set(body.clientRef, attempt);
    if (faults.errorRate > 0 && hashUnit(faults.seed, `${body.clientRef}:err:${attempt}`) * 100 < faults.errorRate) {
      refuse(res, 503, "VENDOR_ERROR", "the vendor failed this call");
    }
    if ((acceptedPerSecond.get(second) ?? 0) >= faults.ratePerSecond) {
      rejected += 1;
      refuse(res, 429, "RATE_LIMITED", "too many messages this second");
    }
    maxAccepted = Math.max(maxAccepted, bump(acceptedPerSecond, second));
    const dropped = hashUnit(faults.seed, body.clientRef) * 100 < faults.dropPercent;
    const entry = ledger.add({
      messageRef: "pending", clientRef: body.clientRef, candidateId: body.candidateId, notificationId: body.notificationId,
      channel: spec.channel, status: dropped ? "dropped" : "delivered", at: clock.iso(), second,
    });
    const messageRef = `${spec.channel}_${entry.seq}_${shortHash(`${body.clientRef}:${entry.seq}`)}`;
    entry.messageRef = messageRef;
    const deliveredAtMs = clock.now().getTime() + faults.receiptDelayMs;
    const list = byRef.get(body.clientRef) ?? [];
    list.push({ messageRef, clientRef: body.clientRef, dropped, deliveredAtMs });
    byRef.set(body.clientRef, list);
    if (!dropped && faults.receiptCallbacks) {
      receipts.push({ clientRef: body.clientRef, traceId: String(res.getHeader("x-trace-id") ?? ""), dueAtMs: deliveredAtMs, nextTryRealMs: 0, tries: 0 });
    }
    logger.info({ messageRef, dropped }, "message accepted");
    res.status(202).json({ messageRef, clientRef: body.clientRef, status: "accepted" });
  }

  function read(req: Request, res: Response): void {
    if (faults.down) refuse(res, 503, "VENDOR_DOWN", "the vendor is down");
    const clientRef = String(req.params["clientRef"]);
    const first = byRef.get(clientRef)?.[0];
    if (!first) throw notFound("MESSAGE_NOT_FOUND", "no message with this reference");
    // A dropped message stays "accepted" for ever: the vendor never says it lost it.
    const delivered = !first.dropped && first.deliveredAtMs <= clock.now().getTime();
    res.json({ clientRef, messageRef: first.messageRef, status: delivered ? "delivered" : "accepted" });
  }

  async function postReceipt(item: QueuedReceipt): Promise<boolean> {
    try {
      const res = await fetch(`${env.NOTIFICATIONS_URL}/vendors/${spec.channel}/receipts`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-vendor-key": env.VENDOR_RECEIPT_KEY, "x-trace-id": item.traceId },
        body: JSON.stringify({ clientRef: item.clientRef, status: "delivered", at: clock.iso() }),
        signal: AbortSignal.timeout(3000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function sendDueReceipts(): Promise<void> {
    const businessNow = clock.now().getTime();
    const realNow = clock.realNow();
    const due = receipts.filter((r) => r.dueAtMs <= businessNow && r.nextTryRealMs <= realNow);
    for (const item of due) {
      receipts = receipts.filter((r) => r !== item);
      const ok = await withTrace(item.traceId.length > 0 ? item.traceId : crypto.randomUUID(), () => postReceipt(item));
      if (ok) continue;
      if (item.tries + 1 < MAX_RECEIPT_TRIES) receipts.push({ ...item, tries: item.tries + 1, nextTryRealMs: clock.realNow() + RECEIPT_RETRY_REAL_MS });
      else logger.warn({ clientRef: item.clientRef }, "receipt not delivered");
    }
  }

  const config: Config = loadConfig();
  initPlatform(config);
  const app = createSimApp(config);
  app.post(`${spec.basePath}/messages`, (req, res, next) => {
    send(req, res).catch(next);
  });
  app.get(`${spec.basePath}/messages/:clientRef`, read);
  if (config.CONTROL_API) {
    app.get("/control/stats", requireRole("controller"), (_req, res) => {
      const body: simulatorsApi.VendorStats = {
        accepted: ledger.list().length, rejected, maxAcceptedPerSecond: maxAccepted, maxCallsPerSecond: maxCalls,
        billedUnits: ledger.list().length,
      };
      res.json(body);
    });
    app.use("/control", controlRouter({ schema: spec.faultsSchema, getFaults: () => faults, setFaults: (next) => { faults = next; }, reset, ledger }));
  }
  finishSimApp(app);
  every(`${spec.channel}.receipts`, 250, sendDueReceipts);
  const port = config.PORT ?? spec.defaultPort;
  app.listen(port, () => logger.info({ port }, "listening"));
}
