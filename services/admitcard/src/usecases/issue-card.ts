import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { clock, emit, type Tx } from "@ph/platform";
import { jobAction, maskName, newQrToken } from "../domain/card.js";
import { completeFinishedRuns } from "./runs.js";

export interface StartedJob {
  reason: "bulk" | "photo_updated" | "reallocated";
  qrToken: string;
}

interface LockedJob extends Record<string, unknown> {
  status: "pending" | "done";
  reason: StartedJob["reason"];
  qr_token: string | null;
  newest: number;
}

async function lockCandidate(tx: Tx, candidateId: string): Promise<void> {
  await tx.execute(sql`select 1 from candidates where candidate_id = ${candidateId} for update`);
}

async function lockJob(tx: Tx, candidateId: string, cardVersion: number): Promise<LockedJob | null> {
  const { rows } = await tx.execute<LockedJob>(sql`
    select j.status, j.reason, j.qr_token,
           coalesce((select max(a.version) from admit_cards a where a.candidate_id = j.candidate_id), 0)::int as newest
    from card_jobs j where j.candidate_id = ${candidateId} and j.card_version = ${cardVersion} for update`);
  return rows[0] ?? null;
}

async function closeJob(tx: Tx, candidateId: string, cardVersion: number): Promise<void> {
  await tx.execute(sql`update card_jobs set status = 'done', done_at = now() where candidate_id = ${candidateId} and card_version = ${cardVersion}`);
  await completeFinishedRuns(tx);
}

/**
 * Step 1 of a job, short and with no lock kept: lock the job row, decide, record the lease (started_at) and pick the
 * QR token once. Returns null when there is nothing to build (job unknown, already done, or a newer card exists).
 */
export async function beginJob(db: NodePgDatabase, candidateId: string, cardVersion: number): Promise<StartedJob | null> {
  return db.transaction(async (tx) => {
    const job = await lockJob(tx, candidateId, cardVersion);
    if (job === null) return null;
    const action = jobAction({ status: job.status, cardVersion, newestIssuedVersion: job.newest });
    if (action === "skip_done") return null;
    if (action === "obsolete") {
      await closeJob(tx, candidateId, cardVersion);
      return null;
    }
    const token = job.qr_token ?? newQrToken();
    await tx.execute(sql`
      update card_jobs set started_at = now(), attempts = attempts + 1, qr_token = ${token}
      where candidate_id = ${candidateId} and card_version = ${cardVersion}`);
    return { reason: job.reason, qrToken: token };
  });
}

export interface BuiltCard {
  candidateId: string;
  cardVersion: number;
  assignmentVersion: number;
  photoVersion: number;
  objectKey: string;
  qrToken: string;
  reason: StartedJob["reason"];
  name: string;
  centreId: string;
  centreName: string;
  shiftId: string;
  seatNo: number;
}

async function supersedeOlder(tx: Tx, card: BuiltCard): Promise<void> {
  const at = clock.iso();
  const { rows } = await tx.execute<{ card_id: string; version: number }>(sql`
    update admit_cards set status = 'superseded', invalidated_at = ${at}, invalid_reason = ${`superseded by version ${card.cardVersion}`}
    where candidate_id = ${card.candidateId} and status = 'valid' and version < ${card.cardVersion}
    returning card_id, version`);
  for (const old of rows) {
    await emit(tx, "admitcard.invalidated", 1, card.candidateId, {
      cardId: old.card_id,
      candidateId: card.candidateId,
      cardVersion: old.version,
      status: "superseded",
      reason: `superseded by version ${card.cardVersion}`,
      at,
    });
  }
}

/**
 * Step 2, after the PDF is in object storage: one transaction. Locks the candidate row and the job row, then
 * supersedes older valid cards, inserts this card (on conflict on the natural key do nothing), emits, closes the job.
 * Returns what happened, for logging.
 */
export async function finishJob(db: NodePgDatabase, card: BuiltCard): Promise<"issued" | "duplicate" | "obsolete"> {
  return db.transaction(async (tx) => {
    await lockCandidate(tx, card.candidateId);
    const job = await lockJob(tx, card.candidateId, card.cardVersion);
    if (job === null) return "duplicate";
    const action = jobAction({ status: job.status, cardVersion: card.cardVersion, newestIssuedVersion: job.newest });
    if (action === "skip_done") return "duplicate";
    if (action === "obsolete") {
      await closeJob(tx, card.candidateId, card.cardVersion);
      return "obsolete";
    }
    await supersedeOlder(tx, card);
    const issuedAt = clock.iso();
    const cardId = randomUUID();
    const inserted = await tx.execute<{ card_id: string }>(sql`
      insert into admit_cards (card_id, candidate_id, version, assignment_version, photo_version, object_key, qr_token, status, issued_at)
      values (${cardId}::uuid, ${card.candidateId}, ${card.cardVersion}, ${card.assignmentVersion}, ${card.photoVersion},
              ${card.objectKey}, ${card.qrToken}, 'valid', ${issuedAt})
      on conflict (candidate_id, version) do nothing
      returning card_id`);
    if (inserted.rows.length > 0) {
      await emit(tx, "admitcard.issued", 1, card.candidateId, {
        cardId,
        candidateId: card.candidateId,
        cardVersion: card.cardVersion,
        assignmentVersion: card.assignmentVersion,
        photoVersion: card.photoVersion,
        objectKey: card.objectKey,
        qrToken: card.qrToken,
        reason: card.reason,
        centreId: card.centreId,
        centreName: card.centreName,
        shiftId: card.shiftId,
        seatNo: card.seatNo,
        maskedName: maskName(card.name),
        issuedAt,
      });
    }
    await closeJob(tx, card.candidateId, card.cardVersion);
    return inserted.rows.length > 0 ? "issued" : "duplicate";
  });
}
