import { defineConfig } from "vitest/config";

// Integration files share one slot, one database and one pair of worker processes, so they run one after another.
export default defineConfig({
  test: { fileParallelism: false, testTimeout: 300_000, hookTimeout: 120_000 },
});
