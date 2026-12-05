import { defineConfig } from "vitest/config";

// Integration files share slot state (one database, one clock offset) and call /control/reset,
// so they run one after another. Bulk runs of 20,000 and 900,000 need generous limits.
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 900_000,
  },
});
