import { defineConfig } from "vitest/config";

// Integration files share one slot (one database, one clock offset, one fault plan) and each starts with
// /control/reset, so they run one after another. The pipeline runs thousands of sheets on a busy laptop.
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 120_000,
  },
});
