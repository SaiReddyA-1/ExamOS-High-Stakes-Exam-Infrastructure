import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { storage } from "@ph/platform";

export const PHOTO_BUCKET = "photos";

export interface StoredImage {
  bytes: Buffer;
  sha256: string;
}

const sha256Of = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

// Six placeholder portraits shipped with the service. A fixed set, so a default photo is repeatable.
const DEFAULT_PHOTOS: StoredImage[] = Array.from({ length: 6 }, (_, i) => {
  const bytes = readFileSync(fileURLToPath(new URL(`../assets/photo-${i + 1}.png`, import.meta.url)));
  return { bytes, sha256: sha256Of(bytes) };
});

/** The default photo for an application: the same idempotency key always gets the same one. */
export function defaultPhotoFor(seedText: string): StoredImage {
  const n = Number.parseInt(createHash("sha256").update(seedText).digest("hex").slice(0, 8), 16);
  return DEFAULT_PHOTOS[n % DEFAULT_PHOTOS.length] as StoredImage;
}

export function defaultPhotoBySha(sha256: string): StoredImage | undefined {
  return DEFAULT_PHOTOS.find((p) => p.sha256 === sha256);
}

export const allDefaultPhotos = (): readonly StoredImage[] => DEFAULT_PHOTOS;

export const sha256Hex = sha256Of;

/** Server-chosen key: candidate id and content hash, so two uploads can never overwrite each other. */
export const photoKey = (candidateId: string, sha256: string, ext: string): string => `${candidateId}/${sha256}.${ext}`;

/** Puts the default photo's bytes if the object is missing (a crash between commit and upload leaves it missing). */
export async function ensurePhotoObject(objectKey: string, sha256: string): Promise<void> {
  if (await storage.exists(PHOTO_BUCKET, objectKey)) return;
  const image = defaultPhotoBySha(sha256);
  if (image) await storage.put(PHOTO_BUCKET, objectKey, image.bytes, "image/png");
}
