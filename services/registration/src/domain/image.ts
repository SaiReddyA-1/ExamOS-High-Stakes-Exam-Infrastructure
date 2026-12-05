const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

export type ImageKind = { ext: "png"; contentType: "image/png" } | { ext: "jpg"; contentType: "image/jpeg" };

const startsWith = (bytes: Uint8Array, magic: number[]): boolean => magic.every((b, i) => bytes[i] === b);

/** The type is decided by the first bytes, never by the Content-Type header the client sent. */
export function detectImage(bytes: Uint8Array): ImageKind | undefined {
  if (startsWith(bytes, PNG_MAGIC)) return { ext: "png", contentType: "image/png" };
  if (startsWith(bytes, JPEG_MAGIC)) return { ext: "jpg", contentType: "image/jpeg" };
  return undefined;
}
