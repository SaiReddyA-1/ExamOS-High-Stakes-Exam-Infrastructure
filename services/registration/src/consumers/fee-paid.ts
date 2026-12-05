import { and, desc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { FeePaidSchema, type Envelope } from "@ph/contracts";
import { clock, emit, handleOnce, logger, PermanentError, RetryableError } from "@ph/platform";
import { applications, photos } from "../db/schema.js";
import { ensurePhotoObject } from "../photos.js";

/**
 * fee.paid confirms the application. The state decides, not the event id: the update only matches a
 * `submitted` row, and application.confirmed is emitted only when a row changed, so a second fee.paid
 * (even with a new event id) changes nothing and announces nothing.
 */
export async function onFeePaid(db: NodePgDatabase, env: Envelope): Promise<void> {
  const parsed = FeePaidSchema.safeParse(env.payload);
  if (!parsed.success) throw new PermanentError("fee.paid payload is not valid");
  const { candidateId } = parsed.data;
  await ensureDefaultPhoto(db, candidateId);
  const result = await handleOnce(db, "registration.fee-paid", env, async (tx) => {
    const changed = await tx
      .update(applications)
      .set({ status: "confirmed", confirmedAt: clock.now() })
      .where(and(eq(applications.candidateId, candidateId), eq(applications.status, "submitted")))
      .returning();
    const app = changed[0];
    if (!app) {
      const [known] = await tx.select({ id: applications.candidateId }).from(applications).where(eq(applications.candidateId, candidateId));
      if (!known) throw new RetryableError(`prerequisite: application ${candidateId} is not stored yet`);
      return;
    }
    const [photo] = await tx.select().from(photos).where(eq(photos.candidateId, candidateId)).orderBy(desc(photos.version)).limit(1);
    if (!photo) throw new RetryableError(`prerequisite: photo of ${candidateId} is not stored yet`);
    const [first, second, third] = app.districtPrefs;
    await emit(tx, "application.confirmed", 1, candidateId, {
      candidateId,
      name: app.name,
      dob: app.dob,
      phone: app.phone,
      whatsappOptIn: app.whatsappOptIn,
      districtPrefs: [first ?? "", second ?? "", third ?? ""],
      needs: { groundFloor: app.needGround, scribe: app.needScribe },
      appliedAt: app.appliedAt.toISOString(),
      photo: { version: photo.version, objectKey: photo.objectKey, sha256: photo.sha256 },
      postPrefs: app.postPrefs,
    });
  });
  logger.info({ candidateId, result }, "fee.paid handled");
}

/** If the process died between the commit of an application and the upload of its default photo, the object is put now. */
async function ensureDefaultPhoto(db: NodePgDatabase, candidateId: string): Promise<void> {
  const [first] = await db.select().from(photos).where(and(eq(photos.candidateId, candidateId), eq(photos.version, 1)));
  if (first?.source === "default") await ensurePhotoObject(first.objectKey, first.sha256);
}
