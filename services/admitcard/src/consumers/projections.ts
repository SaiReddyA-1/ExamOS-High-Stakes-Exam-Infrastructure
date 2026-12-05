import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import {
  ApplicationConfirmedSchema,
  PhotoUpdatedSchema,
  SeatAssignedSchema,
  type Envelope,
} from "@ph/contracts";
import { handleOnce, PermanentError, RetryableError, type Tx } from "@ph/platform";

const CONSUMER = "admitcard";

/** Lock the candidate row first (when it exists) so two events for one candidate apply one after the other. */
async function lockCandidate(tx: Tx, candidateId: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`select 1 from candidates where candidate_id = ${candidateId} for update`);
  return rows.length > 0;
}

async function onApplicationConfirmed(tx: Tx, env: Envelope): Promise<void> {
  const p = ApplicationConfirmedSchema.parse(env.payload);
  await tx.execute(sql`
    insert into candidates (candidate_id, name, photo_version, photo_key, photo_sha256)
    values (${p.candidateId}, ${p.name}, ${p.photo.version}, ${p.photo.objectKey}, ${p.photo.sha256})
    on conflict (candidate_id) do update
      set name = excluded.name, photo_version = excluded.photo_version, photo_key = excluded.photo_key, photo_sha256 = excluded.photo_sha256
      where excluded.photo_version > candidates.photo_version`);
}

async function onPhotoUpdated(tx: Tx, env: Envelope): Promise<void> {
  const p = PhotoUpdatedSchema.parse(env.payload);
  if (!(await lockCandidate(tx, p.candidateId))) throw new RetryableError("prerequisite: application.confirmed has not arrived for this candidate");
  await tx.execute(sql`
    update candidates set photo_version = ${p.photo.version}, photo_key = ${p.photo.objectKey}, photo_sha256 = ${p.photo.sha256}
    where candidate_id = ${p.candidateId} and photo_version < ${p.photo.version}`);
}

async function onSeatAssigned(tx: Tx, env: Envelope): Promise<void> {
  const p = SeatAssignedSchema.parse(env.payload);
  await lockCandidate(tx, p.candidateId);
  await tx.execute(sql`
    insert into seats (candidate_id, assignment_version, centre_id, centre_name, centre_address, centre_district,
                       shift_id, shift_date, reporting_time, seat_no, seat_type)
    values (${p.candidateId}, ${p.assignmentVersion}, ${p.centre.id}, ${p.centre.name}, ${p.centre.address}, ${p.centre.district},
            ${p.shift.id}, ${p.shift.date}, ${p.shift.reportingTime}, ${p.seatNo}, ${p.seatType})
    on conflict (candidate_id) do update
      set assignment_version = excluded.assignment_version, centre_id = excluded.centre_id, centre_name = excluded.centre_name,
          centre_address = excluded.centre_address, centre_district = excluded.centre_district, shift_id = excluded.shift_id,
          shift_date = excluded.shift_date, reporting_time = excluded.reporting_time, seat_no = excluded.seat_no,
          seat_type = excluded.seat_type
      where excluded.assignment_version > seats.assignment_version`);
}

/** One handler for the whole admitcard.events row: dispatch on the event type, each through handleOnce. */
export function projectionHandler(db: NodePgDatabase): (env: Envelope) => Promise<void> {
  return async (env) => {
    const apply = async (fn: (tx: Tx, e: Envelope) => Promise<void>): Promise<void> => {
      await handleOnce(db, `${CONSUMER}.${env.type}`, env, (tx) => fn(tx, env));
    };
    if (env.type === "application.confirmed") return apply(onApplicationConfirmed);
    if (env.type === "photo.updated") return apply(onPhotoUpdated);
    if (env.type === "seat.assigned") return apply(onSeatAssigned);
    throw new PermanentError(`admitcard does not handle ${env.type}`);
  };
}
