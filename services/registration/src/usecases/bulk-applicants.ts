import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { registrationApi } from "@ph/contracts";
import { randomUUID } from "node:crypto";
import { ApplicationConfirmedSchema, EVENTS_EXCHANGE, routingKeyFor, type Envelope } from "@ph/contracts";
import { clock, currentTraceId, outboxTable, storage } from "@ph/platform";
import { makeSyntheticApplicant, seededRandom } from "../domain/applicants.js";
import { applications, photos } from "../db/schema.js";
import { allDefaultPhotos, PHOTO_BUCKET } from "../photos.js";

type BulkApplicantsRequest = registrationApi.BulkApplicantsRequest;

const BATCH = 1000;
const PRODUCER = "registration";
const bulkKey = (seed: number, index: number): string => `bulk-${seed}-${index}`;
const sharedKey = (sha256: string): string => `bulk/${sha256}.png`;

/**
 * Creates `count` confirmed applications from a seed (load and scenario data). The six placeholder photos are stored
 * once and shared, so 20,000 applicants do not mean 20,000 uploads. A repeated seed adds nothing (keys are bulk-<seed>-<n>).
 */
export async function createBulkApplicants(db: NodePgDatabase, req: BulkApplicantsRequest): Promise<{ created: number }> {
  for (const photo of allDefaultPhotos()) await storage.put(PHOTO_BUCKET, sharedKey(photo.sha256), photo.bytes, "image/png");
  const rng = seededRandom(req.seed);
  let created = 0;
  for (let start = 0; start < req.count; start += BATCH) {
    const size = Math.min(BATCH, req.count - start);
    const batch = Array.from({ length: size }, (_, i) => ({ index: start + i, data: makeSyntheticApplicant(rng, start + i, req) }));
    created += await insertBatch(db, req.seed, batch);
  }
  return { created };
}

type Batch = { index: number; data: ReturnType<typeof makeSyntheticApplicant> }[];

async function insertBatch(db: NodePgDatabase, seed: number, batch: Batch): Promise<number> {
  return db.transaction(async (tx) => {
    const now = clock.now();
    const rows = await tx
      .insert(applications)
      .values(
        batch.map(({ index, data }) => ({
          idempotencyKey: bulkKey(seed, index),
          requestHash: "bulk",
          name: data.name,
          dob: data.dob,
          phone: data.phone,
          whatsappOptIn: data.whatsappOptIn,
          districtPrefs: data.districtPrefs,
          needGround: data.needGround,
          needScribe: data.needScribe,
          feeCategory: "general",
          postPrefs: data.postPrefs,
          status: "confirmed",
          appliedAt: now,
          confirmedAt: now,
        })),
      )
      .onConflictDoNothing({ target: applications.idempotencyKey })
      .returning({ candidateId: applications.candidateId, key: applications.idempotencyKey });
    if (rows.length === 0) return 0;
    const byKey = new Map(batch.map((b) => [bulkKey(seed, b.index), b.data]));
    const photoList = allDefaultPhotos();
    const photoRows = rows.map((r, i) => {
      const photo = photoList[i % photoList.length];
      if (!photo) throw new Error("no default photos loaded");
      return { candidateId: r.candidateId, version: 1, objectKey: sharedKey(photo.sha256), sha256: photo.sha256, source: "default" };
    });
    await tx.insert(photos).values(photoRows);
    const occurredAt = now.toISOString();
    const traceId = currentTraceId();
    const outboxRows = rows.map((r, i) => {
      const data = byKey.get(r.key);
      const photo = photoRows[i];
      if (!data || !photo) throw new Error("bulk row without data");
      const payload = ApplicationConfirmedSchema.parse({
        candidateId: r.candidateId,
        name: data.name,
        dob: data.dob,
        phone: data.phone,
        whatsappOptIn: data.whatsappOptIn,
        districtPrefs: data.districtPrefs,
        needs: { groundFloor: data.needGround, scribe: data.needScribe },
        appliedAt: occurredAt,
        photo: { version: 1, objectKey: photo.objectKey, sha256: photo.sha256 },
        postPrefs: data.postPrefs,
      });
      const eventId = randomUUID();
      const envelope: Envelope = { id: eventId, type: "application.confirmed", version: 1, occurredAt, producer: PRODUCER, traceId, subject: r.candidateId, payload };
      return {
        outboxId: randomUUID(), eventId, kind: "event", exchange: EVENTS_EXCHANGE, routingKey: routingKeyFor("application.confirmed", 1), envelope, traceId,
      };
    });
    // One multi-row insert instead of one emit() per applicant: same outbox rows, far fewer round trips for 5,000 at a time.
    await tx.insert(outboxTable).values(outboxRows);
    return rows.length;
  });
}
