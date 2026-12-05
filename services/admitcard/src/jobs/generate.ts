import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { AdmitcardGenerateJobSchema, type Envelope } from "@ph/contracts";
import { logger, PermanentError, RetryableError, storage } from "@ph/platform";
import { ADMIT_CARDS_BUCKET, cardObjectKey, PHOTOS_BUCKET, verifyUrl } from "../domain/card.js";
import { buildCardPdf } from "../pdf.js";
import { beginJob, finishJob, type StartedJob } from "../usecases/issue-card.js";

export interface GenerateDeps {
  db: NodePgDatabase;
  publicBaseUrl: string;
  crashPoint: (name: string) => Promise<void>;
}

interface Projection extends Record<string, unknown> {
  name: string;
  photo_version: number;
  photo_key: string;
  assignment_version: number;
  centre_id: string;
  centre_name: string;
  centre_address: string;
  shift_id: string;
  shift_date: string;
  reporting_time: string;
  seat_no: number;
  seat_type: string;
}

async function loadProjection(db: NodePgDatabase, candidateId: string): Promise<Projection> {
  const { rows } = await db.execute<Projection>(sql`
    select c.name, c.photo_version, c.photo_key, s.assignment_version, s.centre_id, s.centre_name, s.centre_address,
           s.shift_id, s.shift_date, s.reporting_time, s.seat_no, s.seat_type
    from candidates c join seats s on s.candidate_id = c.candidate_id where c.candidate_id = ${candidateId}`);
  const row = rows[0];
  if (row === undefined) throw new RetryableError(`prerequisite: candidate or seat projection missing for a card job`);
  return row;
}

async function loadPhoto(key: string): Promise<Buffer> {
  try {
    return await storage.getBuffer(PHOTOS_BUCKET, key);
  } catch (err) {
    if ((err as { name?: string }).name === "NoSuchKey") throw new RetryableError("prerequisite: photo object is not in storage yet");
    throw err;
  }
}

async function renderCard(deps: GenerateDeps, candidateId: string, cardVersion: number, started: StartedJob, p: Projection): Promise<Buffer> {
  const photo = await loadPhoto(p.photo_key);
  try {
    return await buildCardPdf({
      name: p.name,
      candidateId,
      centreName: p.centre_name,
      centreAddress: p.centre_address,
      shiftId: p.shift_id,
      shiftDate: p.shift_date,
      reportingTime: p.reporting_time,
      seatNo: p.seat_no,
      seatType: p.seat_type,
      cardVersion,
      verifyUrl: verifyUrl(deps.publicBaseUrl, started.qrToken),
      photo,
    });
  } catch (err) {
    // The same bytes will fail every time, so retrying is pointless.
    throw new PermanentError(`card could not be drawn: ${err instanceof Error ? err.message : "unknown"}`);
  }
}

/**
 * The job handler. Safe to run twice, and to run for a job that is already done or out of date:
 * 1. lease the job row (short transaction), 2. build the PDF and upload it to a key derived from the card,
 * 3. crash point, 4. one transaction that supersedes, inserts the card, emits and closes the job.
 * The wrapper acks only after this returns, so a crash anywhere repeats the job and the natural key absorbs it.
 */
export async function handleGenerateJob(deps: GenerateDeps, env: Envelope): Promise<void> {
  const parsed = AdmitcardGenerateJobSchema.safeParse(env.payload);
  if (!parsed.success) throw new PermanentError("invalid admitcard.generate payload");
  const { candidateId, cardVersion } = parsed.data;
  const started = await beginJob(deps.db, candidateId, cardVersion);
  if (started === null) {
    logger.info({ candidateId, cardVersion }, "card job needs no work");
    return;
  }
  const p = await loadProjection(deps.db, candidateId);
  const pdf = await renderCard(deps, candidateId, cardVersion, started, p);
  const objectKey = cardObjectKey(candidateId, cardVersion);
  await storage.put(ADMIT_CARDS_BUCKET, objectKey, pdf, "application/pdf");
  await deps.crashPoint("admitcard.after_upload");
  const outcome = await finishJob(deps.db, {
    candidateId,
    cardVersion,
    assignmentVersion: p.assignment_version,
    photoVersion: p.photo_version,
    objectKey,
    qrToken: started.qrToken,
    reason: started.reason,
    name: p.name,
    centreId: p.centre_id,
    centreName: p.centre_name,
    shiftId: p.shift_id,
    seatNo: p.seat_no,
  });
  logger.info({ candidateId, cardVersion, outcome }, "card job finished");
}
