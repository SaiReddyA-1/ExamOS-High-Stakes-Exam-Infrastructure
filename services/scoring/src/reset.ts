import { clearKeyCache } from "./db/keys.js";

/** Tables are truncated by the platform's /control/reset; this clears what lives only in memory. */
export async function resetScoring(): Promise<void> {
  clearKeyCache();
}
