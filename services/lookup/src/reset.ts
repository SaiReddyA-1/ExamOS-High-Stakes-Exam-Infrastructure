import { redis } from "@ph/platform";
import { clearLocalFailures } from "./read/limiter.js";

/** After /control/reset has emptied the tables: forget every cached value and failed-attempt counter of this slot. */
export function lookupReset(invalidate: () => void): () => Promise<void> {
  return async () => {
    for (const pattern of ["res:*", "cand:*", "lf:*"]) {
      const keys = await redis.keys(pattern);
      if (keys.length > 0) await redis.del(...keys);
    }
    clearLocalFailures();
    invalidate();
  };
}
