import { defineConfig } from "vitest/config";

// Integration files share one slot (one clock offset, one fault plan, one gateway), so they run one after another.
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
