import { sql } from "drizzle-orm";
import {
  AdmitcardInvalidatedSchema,
  AdmitcardIssuedV2Schema,
  AdmitcardRunStartedSchema,
  ApplicationConfirmedSchema,
  OpsAlertSchema,
  ResultRevisionApprovedSchema,
  SelectionChangedSchema,
  upcast,
  type Envelope,
} from "@ph/contracts";
import { PermanentError, type Tx } from "@ph/platform";
import type { LookupSettings } from "../config.js";
import { dobHash } from "../domain/dob.js";
import { maskName, maskPhone } from "../domain/mask.js";
import { timelineFact } from "../domain/timeline.js";
import { loadSnapshot } from "./snapshot.js";

const jsonb = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;

async function onApplicationConfirmed(tx: Tx, env: Envelope, settings: LookupSettings): Promise<void> {
  const p = ApplicationConfirmedSchema.parse(env.payload);
  await tx.execute(sql`
    insert into candidates (candidate_id, dob_hash, masked_name, masked_phone)
    values (${p.candidateId}, ${dobHash(settings.LOOKUP_PEPPER, p.candidateId, p.dob)}, ${maskName(p.name)}, ${maskPhone(p.phone)})
    on conflict (candidate_id) do update
      set dob_hash = excluded.dob_hash, masked_name = excluded.masked_name, masked_phone = excluded.masked_phone`);
}

/** Version 1 and 2 of admitcard.issued give one shape. */
async function onCardIssued(tx: Tx, env: Envelope): Promise<void> {
  const p = AdmitcardIssuedV2Schema.parse(env.version === 2 ? env.payload : upcast(env, 2).payload);
  const status = sql`case when exists (select 1 from cards where candidate_id = ${p.candidate.id} and version > ${p.card.version}) then 'superseded' else 'valid' end`;
  await tx.execute(sql`
    insert into cards (card_id, candidate_id, version, status, qr_token, object_key, centre_id, centre_name, shift_id, seat_no, masked_name, issued_at)
    values (${p.card.id}, ${p.candidate.id}, ${p.card.version}, ${status}, ${p.card.qrToken}, ${p.card.objectKey}, ${p.seat.centreId},
            ${p.seat.centreName}, ${p.seat.shiftId}, ${p.seat.seatNo}, ${p.candidate.maskedName}, ${p.card.issuedAt})
    on conflict (card_id) do update
      set qr_token = excluded.qr_token, object_key = excluded.object_key, centre_id = excluded.centre_id,
          centre_name = excluded.centre_name, shift_id = excluded.shift_id, seat_no = excluded.seat_no,
          masked_name = excluded.masked_name, issued_at = excluded.issued_at`);
  // An older card is never valid beside a newer one, even when its invalidation event is late.
  await tx.execute(sql`
    update cards set status = 'superseded'
    where candidate_id = ${p.candidate.id} and version < ${p.card.version} and status = 'valid'`);
}

/** An invalidation can arrive before the card it names: the row is created as a stub and the issue event only fills its fields. */
async function onCardInvalidated(tx: Tx, env: Envelope): Promise<void> {
  const p = AdmitcardInvalidatedSchema.parse(env.payload);
  await tx.execute(sql`
    insert into cards (card_id, candidate_id, version, status, invalidated_at, reason)
    values (${p.cardId}, ${p.candidateId}, ${p.cardVersion}, ${p.status}, ${p.at}, ${p.reason})
    on conflict (card_id) do update
      set status = case when cards.status = 'valid' then excluded.status else cards.status end,
          invalidated_at = coalesce(cards.invalidated_at, excluded.invalidated_at),
          reason = coalesce(cards.reason, excluded.reason)`);
}

async function onRevisionApproved(tx: Tx, env: Envelope, settings: LookupSettings): Promise<void> {
  const p = ResultRevisionApprovedSchema.parse(env.payload);
  await tx.execute(sql`
    insert into revisions (revision_no, kind, reason, publish_at, key_versions, normalisation_version, supersedes,
                           snapshot_key, snapshot_sha256, entry_count, loaded)
    values (${p.revisionNo}, ${p.kind}, ${p.reason}, ${p.publishAt}, ${jsonb(p.keyVersions)}, ${p.normalisationVersion}, ${p.supersedes},
            ${p.snapshot.objectKey}, ${p.snapshot.sha256}, ${p.snapshot.count}, false)
    on conflict (revision_no) do nothing`);
  const { rows } = await tx.execute<{ loaded: boolean; snapshot_sha256: string }>(
    sql`select loaded, snapshot_sha256 from revisions where revision_no = ${p.revisionNo} for update`,
  );
  const row = rows[0];
  if (row === undefined) throw new PermanentError("revision row vanished");
  if (row.loaded) return;
  if (row.snapshot_sha256 !== p.snapshot.sha256) throw new PermanentError(`revision ${p.revisionNo} was announced twice with different snapshots`);
  await loadSnapshot(tx, p.revisionNo, p.snapshot, settings.LOOKUP_SNAPSHOT_BATCH);
  await tx.execute(sql`update revisions set loaded = true where revision_no = ${p.revisionNo}`);
}

async function onSelectionChanged(tx: Tx, env: Envelope): Promise<void> {
  const p = SelectionChangedSchema.parse(env.payload);
  await tx.execute(sql`
    insert into dept_changes (department_id, seq, revision_no, publish_at, body)
    values (${p.departmentId}, ${p.seq}, ${p.revisionNo}, ${p.publishAt}, ${jsonb(p)})
    on conflict do nothing`);
}

async function onAlert(tx: Tx, env: Envelope): Promise<void> {
  const p = OpsAlertSchema.parse(env.payload);
  await tx.execute(sql`
    insert into alerts (event_id, code, severity, message, context, occurred_at)
    values (${env.id}, ${p.code}, ${p.severity}, ${p.message}, ${jsonb(p.context)}, ${env.occurredAt})
    on conflict do nothing`);
}

async function onRunStarted(tx: Tx, env: Envelope): Promise<void> {
  const p = AdmitcardRunStartedSchema.parse(env.payload);
  await tx.execute(sql`
    insert into card_runs (run_id, total, started_at) values (${p.runId}, ${p.total}, ${env.occurredAt})
    on conflict do nothing`);
}

/** Sheet events: remember who owns the sheet, then write the timeline row. */
async function onSheetOrTimeline(tx: Tx, env: Envelope): Promise<void> {
  const p = env.payload as { sheetId?: string; candidateId?: string | null };
  if (typeof p.sheetId === "string" && typeof p.candidateId === "string") {
    await tx.execute(sql`insert into sheet_owners (sheet_id, candidate_id) values (${p.sheetId}, ${p.candidateId}) on conflict do nothing`);
  }
  let owner: string | null = null;
  if (env.type === "sheet.review.resolved" && typeof p.sheetId === "string") {
    const { rows } = await tx.execute<{ candidate_id: string }>(sql`select candidate_id from sheet_owners where sheet_id = ${p.sheetId}`);
    owner = rows[0]?.candidate_id ?? null;
  }
  await writeTimeline(tx, env, owner);
}

async function writeTimeline(tx: Tx, env: Envelope, owner: string | null): Promise<void> {
  const fact = timelineFact(env, () => owner);
  if (fact === null) return;
  await tx.execute(sql`
    insert into timeline (event_id, candidate_id, occurred_at, type, summary, trace_id)
    values (${env.id}, ${fact.candidateId}, ${env.occurredAt}, ${env.type}, ${jsonb(fact.summary)}, ${env.traceId})
    on conflict do nothing`);
}

/**
 * Applies one fact to the read models. Every write is a function of the envelope alone (no clock, no random), so
 * replaying the event log in arrival order rebuilds identical tables.
 */
export async function applyEvent(tx: Tx, env: Envelope, settings: LookupSettings): Promise<void> {
  switch (env.type) {
    case "application.confirmed":
      await onApplicationConfirmed(tx, env, settings);
      return writeTimeline(tx, env, null);
    case "admitcard.issued":
      await onCardIssued(tx, env);
      return writeTimelineIssued(tx, env);
    case "admitcard.invalidated":
      await onCardInvalidated(tx, env);
      return writeTimelineInvalidated(tx, env);
    case "result.revision.approved":
      return onRevisionApproved(tx, env, settings);
    case "selection.changed":
      return onSelectionChanged(tx, env);
    case "ops.alert":
      return onAlert(tx, env);
    case "admitcard.run.started":
      return onRunStarted(tx, env);
    case "sheet.received":
    case "sheet.read":
    case "sheet.review.required":
    case "sheet.review.resolved":
      return onSheetOrTimeline(tx, env);
    case "photo.updated":
    case "fee.paid":
    case "refund.completed":
    case "seat.assigned":
    case "sheet.flagged":
    case "objection.resolved":
    case "notification.delivered":
      return writeTimeline(tx, env, null);
    // Facts with no candidate row: they stay in the event log, and the overview counts them.
    case "allocation.completed":
    case "centre.cancelled":
    case "sheet.quarantined":
    case "key.published":
      return;
    default:
      throw new PermanentError(`lookup does not handle ${env.type}`);
  }
}

async function writeTimelineIssued(tx: Tx, env: Envelope): Promise<void> {
  const p = AdmitcardIssuedV2Schema.parse(env.version === 2 ? env.payload : upcast(env, 2).payload);
  const summary = {
    cardId: p.card.id,
    cardVersion: p.card.version,
    version: p.card.version,
    centreName: p.seat.centreName,
    shiftId: p.seat.shiftId,
    seatNo: p.seat.seatNo,
    issuedAt: p.card.issuedAt,
    reason: p.cause,
  };
  await tx.execute(sql`
    insert into timeline (event_id, candidate_id, occurred_at, type, summary, trace_id)
    values (${env.id}, ${p.candidate.id}, ${env.occurredAt}, 'admitcard.issued', ${jsonb(summary)}, ${env.traceId})
    on conflict do nothing`);
}

async function writeTimelineInvalidated(tx: Tx, env: Envelope): Promise<void> {
  const p = AdmitcardInvalidatedSchema.parse(env.payload);
  const summary = { cardId: p.cardId, cardVersion: p.cardVersion, version: p.cardVersion, status: p.status, reason: p.reason, at: p.at };
  await tx.execute(sql`
    insert into timeline (event_id, candidate_id, occurred_at, type, summary, trace_id)
    values (${env.id}, ${p.candidateId}, ${env.occurredAt}, 'admitcard.invalidated', ${jsonb(summary)}, ${env.traceId})
    on conflict do nothing`);
}
