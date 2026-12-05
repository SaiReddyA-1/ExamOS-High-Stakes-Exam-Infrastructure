import { defineConfig } from "vitest/config";

// Integration files share one slot: its Redis DB holds a single clock offset and fault plan, and
// /control/reset sets the offset back to 0. Files run one after another so a reset in one file
// never moves the clock under another. Children (tsx) can take seconds to boot on a busy laptop,
// so the per-test limit is generous.
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
