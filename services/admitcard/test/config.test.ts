import { describe, expect, it } from "vitest";
import { loadAdmitcardSettings } from "../src/config.js";

describe("loadAdmitcardSettings", () => {
  it("has production-like defaults", () => {
    expect(loadAdmitcardSettings({})).toEqual({
      PUBLIC_BASE_URL: "http://localhost:8080",
      ADMITCARD_PREFETCH: 4,
      ADMITCARD_SWEEP_STALE_SECONDS: 120,
      ADMITCARD_SWEEP_INTERVAL_MS: 15000,
    });
  });
  it("drops a trailing slash and rejects bad values", () => {
    expect(loadAdmitcardSettings({ PUBLIC_BASE_URL: "https://x.example/" }).PUBLIC_BASE_URL).toBe("https://x.example");
    expect(() => loadAdmitcardSettings({ ADMITCARD_PREFETCH: "0" })).toThrow();
    expect(() => loadAdmitcardSettings({ ADMITCARD_SWEEP_STALE_SECONDS: "5" })).toThrow();
  });
});
