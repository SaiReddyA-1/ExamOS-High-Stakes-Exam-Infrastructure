import { createHash } from "node:crypto";

/**
 * The hash intake.closed carries: sha256 hex of the sheet ids sorted by code unit order and joined by "\n"
 * (no trailing newline). Sorted here, not in SQL, so a database collation can never change the order.
 */
export function sheetSetHash(sheetIds: readonly string[]): string {
  const sorted = [...sheetIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256").update(sorted.join("\n"), "utf8").digest("hex");
}
