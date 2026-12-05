// Opaque keyset cursors for the export routes: base64url of the last key on the page.

export function encodeCursor(parts: readonly (string | number)[]): string {
  return Buffer.from(JSON.stringify(parts), "utf8").toString("base64url");
}

/** Returns null for anything that is not a cursor this service made. */
export function decodeCursor(cursor: string): (string | number)[] | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length === 0) return null;
    return value.every((v) => typeof v === "string" || typeof v === "number") ? (value as (string | number)[]) : null;
  } catch {
    return null;
  }
}
