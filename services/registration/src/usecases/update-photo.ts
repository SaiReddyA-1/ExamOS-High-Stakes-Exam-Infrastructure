import { desc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { emit, HttpError, notFound, storage } from "@ph/platform";
import { detectImage } from "../domain/image.js";
import { applications, photos } from "../db/schema.js";
import { PHOTO_BUCKET, photoKey, sha256Hex } from "../photos.js";

/**
 * Stores a new photo version. The bytes go to object storage first under a key made from the content hash
 * (so concurrent uploads cannot overwrite each other); then one transaction numbers the version and announces it.
 */
export async function updatePhoto(db: NodePgDatabase, candidateId: string, bytes: Buffer): Promise<{ photoVersion: number }> {
  const kind = detectImage(bytes);
  if (!kind) throw new HttpError(415, "UNSUPPORTED_IMAGE", "the file is not a PNG or JPEG image");
  const sha256 = sha256Hex(bytes);
  const objectKey = photoKey(candidateId, sha256, kind.ext);
  await storage.put(PHOTO_BUCKET, objectKey, bytes, kind.contentType);
  return db.transaction(async (tx) => {
    // The application row is the lock that numbers versions one at a time.
    const [app] = await tx.select({ id: applications.candidateId }).from(applications).where(eq(applications.candidateId, candidateId)).for("update");
    if (!app) throw notFound("APPLICATION_NOT_FOUND", "not found");
    const [latest] = await tx.select({ version: photos.version }).from(photos).where(eq(photos.candidateId, candidateId)).orderBy(desc(photos.version)).limit(1);
    const version = (latest?.version ?? 0) + 1;
    await tx.insert(photos).values({ candidateId, version, objectKey, sha256, source: "upload" });
    await emit(tx, "photo.updated", 1, candidateId, { candidateId, photo: { version, objectKey, sha256 } });
    return { photoVersion: version };
  });
}
