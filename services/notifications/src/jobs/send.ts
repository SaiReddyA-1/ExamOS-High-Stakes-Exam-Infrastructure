import { setTimeout as sleep } from "node:timers/promises";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { DeliveryJobSchema, type Envelope } from "@ph/contracts";
import { clock, logger, PermanentError, rateLimit, RetryableError } from "@ph/platform";
import type { NotifySettings } from "../config.js";
import type { Breaker } from "../domain/breaker.js";
import { smsText, whatsappMessage, type Channel, type NotificationKind } from "../domain/message.js";
import { claimAction, type ClaimAction } from "../domain/plan.js";
import { markDelivered, markFailed, recordAccepted, releaseForRetry } from "../usecases/transitions.js";
import type { QueryResult, VendorClient } from "../vendor/client.js";

/** Tokens taken in the last milliseconds of a real second are not used: the call would reach the vendor in the next one. */
const WINDOW_MARGIN_MS = 50;
const MAX_LIMITER_WAIT_MS = 120_000;

export interface SendDeps {
  db: NodePgDatabase;
  settings: NotifySettings;
  channel: Channel;
  vendor: VendorClient;
  breaker: Breaker;
  crashPoint: (name: string) => Promise<void>;
}

interface Row extends Record<string, unknown> {
  status: string;
  channel: Channel;
  attempts: number;
  seconds_since_sending: number | null;
}

interface Context extends Record<string, unknown> {
  client_ref: string;
  notification_id: string;
  candidate_id: string;
  kind: NotificationKind;
  phone: string | null;
}

const timeoutOf = (s: NotifySettings, channel: Channel): number => (channel === "sms" ? s.NOTIFY_SMS_TIMEOUT_MS : s.NOTIFY_WHATSAPP_TIMEOUT_MS);
const rateOf = (s: NotifySettings, channel: Channel): number => (channel === "sms" ? s.NOTIFY_SMS_RATE_PER_SECOND : s.NOTIFY_WHATSAPP_RATE_PER_SECOND);

/**
 * Write-ahead: the row says `sending` (with the real time and the try count) before the vendor is called. A fresh
 * `queued` row is claimed with one conditional update, so two copies of a job cannot both send. A `sending` row left
 * by a dead worker is taken over only after the vendor-call window has passed, and then the vendor is asked first.
 */
async function claim(db: NodePgDatabase, deliveryId: string, channel: Channel, takeoverSeconds: number): Promise<ClaimAction | "missing"> {
  const claimed = await db.execute(sql`
    update deliveries set status = 'sending', sending_at = now(), attempts = attempts + 1
    where delivery_id = ${deliveryId} and channel = ${channel} and status = 'queued' returning delivery_id`);
  if (claimed.rows.length > 0) return "send";
  const { rows } = await db.execute<Row>(sql`
    select status, channel, attempts, extract(epoch from (now() - sending_at))::float8 as seconds_since_sending
    from deliveries where delivery_id = ${deliveryId}`);
  const row = rows[0];
  if (!row) return "missing";
  if (row.channel !== channel) throw new PermanentError(`delivery is for ${row.channel}, not ${channel}`);
  const action = claimAction(row.status, row.seconds_since_sending, takeoverSeconds);
  if (action !== "take_over") return action;
  const taken = await db.execute(sql`
    update deliveries set sending_at = now(), attempts = attempts + 1
    where delivery_id = ${deliveryId} and status = 'sending' and sending_at <= now() - make_interval(secs => ${takeoverSeconds}) returning delivery_id`);
  return taken.rows.length > 0 ? "take_over" : "wait";
}

async function loadContext(db: NodePgDatabase, deliveryId: string): Promise<Context | undefined> {
  const { rows } = await db.execute<Context>(sql`
    select d.client_ref, n.notification_id, n.candidate_id, n.kind, c.phone
    from deliveries d join notifications n on n.notification_id = d.notification_id
    left join contacts c on c.candidate_id = n.candidate_id
    where d.delivery_id = ${deliveryId}`);
  return rows[0];
}

function bodyFor(ctx: Context & { phone: string }, channel: Channel, baseUrl: string): Record<string, unknown> {
  const base = { clientRef: ctx.client_ref, to: ctx.phone, candidateId: ctx.candidate_id, notificationId: ctx.notification_id };
  return channel === "sms"
    ? { ...base, text: smsText(ctx.kind, ctx.candidate_id, baseUrl) }
    : { ...base, ...whatsappMessage(ctx.kind, ctx.candidate_id, baseUrl) };
}

const windowOf = (): number => Math.floor(clock.realNow() / 1000);

/** One token of the shared per-second limiter, valid for the real second it returns. Waits for the next second when the limit is used up. */
async function takeToken(channel: Channel, limit: number): Promise<number> {
  const until = clock.realNow() + MAX_LIMITER_WAIT_MS;
  for (;;) {
    const window = windowOf();
    const granted = await rateLimit(`notify.${channel}`, limit);
    const left = 1000 - (clock.realNow() % 1000);
    if (granted && window === windowOf() && left > WINDOW_MARGIN_MS) return window;
    if (clock.realNow() > until) throw new RetryableError("rate limiter: no token within the wait limit");
    await sleep(left + Math.floor(Math.random() * 25));
  }
}

async function acceptedFromQuery(deps: SendDeps, deliveryId: string, answer: QueryResult & { kind: "found" }, clientRef: string): Promise<void> {
  await recordAccepted(deps.db, deliveryId, timeoutOf(deps.settings, deps.channel), deps.settings.NOTIFY_POLL_AFTER_SECONDS);
  if (answer.status === "delivered") await markDelivered(deps.db, clientRef);
}

/** After a crash or an unknown outcome: the vendor knows by client reference whether it took the message. */
async function recover(deps: SendDeps, deliveryId: string, ctx: Context): Promise<"settled" | "not_sent"> {
  const answer = await deps.vendor.query(deps.channel, ctx.client_ref);
  if (answer.kind === "unavailable") throw new RetryableError("vendor status query unavailable");
  if (answer.kind === "missing") return "not_sent";
  await acceptedFromQuery(deps, deliveryId, answer, ctx.client_ref);
  logger.info({ deliveryId, channel: deps.channel }, "message found at the vendor after a restart, not sent again");
  return "settled";
}

async function giveUp(deps: SendDeps, deliveryId: string, why: string): Promise<void> {
  logger.warn({ deliveryId, channel: deps.channel, why }, "delivery given up on this channel");
  await markFailed(deps.db, deliveryId);
}

async function attemptsOf(db: NodePgDatabase, deliveryId: string): Promise<number> {
  const { rows } = await db.execute<{ attempts: number }>(sql`select attempts from deliveries where delivery_id = ${deliveryId}`);
  return rows[0]?.attempts ?? 0;
}

/** The vendor failed or did not answer: wait for the next try, or give the channel up after the last one. */
async function failedTry(deps: SendDeps, deliveryId: string, release: boolean, why: string): Promise<void> {
  deps.breaker.failure(clock.realNow());
  if ((await attemptsOf(deps.db, deliveryId)) >= deps.settings.NOTIFY_MAX_SEND_ATTEMPTS) return giveUp(deps, deliveryId, why);
  if (release) await releaseForRetry(deps.db, deliveryId);
  throw new RetryableError(`vendor: ${why}`);
}

async function callVendor(deps: SendDeps, deliveryId: string, ctx: Context & { phone: string }): Promise<void> {
  const limit = rateOf(deps.settings, deps.channel);
  for (;;) {
    const pause = deps.breaker.waitMs(clock.realNow());
    if (pause > 0) await sleep(pause);
    const window = await takeToken(deps.channel, limit).catch(async (err: unknown) => {
      await releaseForRetry(deps.db, deliveryId);
      throw err;
    });
    // A pause between the token and the call (a busy process) can carry the call into the next second: take a new token then.
    if (window !== windowOf()) continue;
    const result = await deps.vendor.send(deps.channel, bodyFor(ctx, deps.channel, deps.settings.PUBLIC_BASE_URL));
    await deps.crashPoint("notify.after_send");
    switch (result.kind) {
      case "accepted":
        deps.breaker.success();
        await recordAccepted(deps.db, deliveryId, timeoutOf(deps.settings, deps.channel), deps.settings.NOTIFY_POLL_AFTER_SECONDS);
        return;
      case "rate_limited":
        await sleep(result.retryAfterMs);
        continue;
      case "refused":
        return failedTry(deps, deliveryId, true, `status ${result.status}`);
      case "rejected":
        return giveUp(deps, deliveryId, `rejected with ${result.status}`);
      case "unknown": {
        const outcome = await recover(deps, deliveryId, ctx);
        if (outcome === "settled") return;
        // The vendor may still be working on the call that timed out, so the row stays `sending` and a later
        // delivery of the job takes it over after the window; releasing it now could send a second copy.
        return failedTry(deps, deliveryId, false, "no answer");
      }
    }
  }
}

/** The job handler of one channel: idempotent by delivery id, never sends a second copy on the same channel. */
export async function handleSendJob(deps: SendDeps, env: Envelope): Promise<void> {
  const { deliveryId } = DeliveryJobSchema.parse(env.payload);
  const action = await claim(deps.db, deliveryId, deps.channel, deps.settings.NOTIFY_TAKEOVER_SECONDS);
  if (action === "missing") throw new PermanentError("delivery does not exist");
  if (action === "done") return;
  if (action === "wait") throw new RetryableError("another worker is sending this delivery");
  await deps.crashPoint("notify.before_send");
  const ctx = await loadContext(deps.db, deliveryId);
  if (!ctx) throw new PermanentError("delivery has no notification");
  if (action === "take_over" && (await recover(deps, deliveryId, ctx)) === "settled") return;
  if (ctx.phone === null) return giveUp(deps, deliveryId, "no contact");
  await callVendor(deps, deliveryId, { ...ctx, phone: ctx.phone });
}
