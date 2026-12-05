import { defineConfig } from "vitest/config";

// Integration files start child processes (tsx) and talk to the shared broker in parallel; on a busy
// laptop a child can take several seconds to boot, so the per-test limit is generous.
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
