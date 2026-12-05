import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { registrationApi } from "@ph/contracts";
import { conflict, clock, emit, storage } from "@ph/platform";
import { applications, photos } from "../db/schema.js";
import { requestHash } from "../domain/request-hash.js";
import { defaultPhotoFor, photoKey, PHOTO_BUCKET } from "../photos.js";

type CreateApplicationRequest = registrationApi.CreateApplicationRequest;

export interface SubmitResult {
  candidateId: string;
  replayed: boolean;
}

type Existing = { candidateId: string; requestHash: string };

async function insertNew(db: NodePgDatabase, key: string, hash: string, input: CreateApplicationRequest): Promise<string | undefined> {
  const photo = defaultPhotoFor(key);
  return db.transaction(async (tx) => {
    const appliedAt = clock.now();
    const [row] = await tx
      .insert(applications)
      .values({
        idempotencyKey: key,
        requestHash: hash,
        name: input.name,
        dob: input.dob,
        phone: input.phone,
        whatsappOptIn: input.whatsappOptIn,
        districtPrefs: input.districtPrefs,
        needGround: input.needs.groundFloor,
        needScribe: input.needs.scribe,
        feeCategory: input.feeCategory,
        postPrefs: input.postPrefs,
        status: "submitted",
        appliedAt,
      })
      .onConflictDoNothing({ target: applications.idempotencyKey })
      .returning({ candidateId: applications.candidateId });
    // Another request with the same key got there first (and, if it is still open, committed before this insert returned).
    if (!row) return undefined;
    await tx.insert(photos).values({
      candidateId: row.candidateId,
      version: 1,
      objectKey: photoKey(row.candidateId, photo.sha256, "png"),
      sha256: photo.sha256,
      source: "default",
    });
    await emit(tx, "application.submitted", 1, row.candidateId, {
      candidateId: row.candidateId,
      feeCategory: input.feeCategory,
      appliedAt: appliedAt.toISOString(),
    });
    return row.candidateId;
  });
}

/** Puts the default photo's bytes. Same key and same bytes every time, so it is safe on a replay and after a crash. */
async function storeDefaultPhoto(candidateId: string, key: string): Promise<void> {
  const photo = defaultPhotoFor(key);
  await storage.put(PHOTO_BUCKET, photoKey(candidateId, photo.sha256, "png"), photo.bytes, "image/png");
}

async function findExisting(db: NodePgDatabase, key: string): Promise<Existing | undefined> {
  const [row] = await db
    .select({ candidateId: applications.candidateId, requestHash: applications.requestHash })
    .from(applications)
    .where(eq(applications.idempotencyKey, key));
  return row;
}

/**
 * One application per Idempotency-Key. The same key with the same body returns the same candidate;
 * the same key with a different body is refused with 409 IDEMPOTENCY_KEY_REUSED.
 */
export async function submitApplication(db: NodePgDatabase, key: string, input: CreateApplicationRequest): Promise<SubmitResult> {
  const hash = requestHash(input);
  const created = await insertNew(db, key, hash, input);
  if (created) {
    await storeDefaultPhoto(created, key);
    return { candidateId: created, replayed: false };
  }
  const existing = await findExisting(db, key);
  if (!existing) throw new Error("application vanished after an idempotency conflict");
  if (existing.requestHash !== hash) throw conflict("IDEMPOTENCY_KEY_REUSED", "this Idempotency-Key was used with a different request body");
  await storeDefaultPhoto(existing.candidateId, key);
  return { candidateId: existing.candidateId, replayed: true };
}
