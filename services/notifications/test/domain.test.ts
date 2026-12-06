import { describe, expect, it } from "vitest";
import { loadNotifySettings } from "../src/config.js";
import { createBreaker } from "../src/domain/breaker.js";
import { linkFor, smsText, whatsappMessage, type NotificationKind } from "../src/domain/message.js";
import { claimAction, confirmByMs, jobQueueFor, kindForEntry, otherChannel, primaryChannel, priorityFor } from "../src/domain/plan.js";
import { sameKey } from "../src/domain/receipt.js";

const KINDS: NotificationKind[] = ["result", "result_corrected", "admit_card_reissued"];
const BASE = "http://example.test";
const ID = "C0001234";

describe("message text", () => {
  it.each(KINDS)("sms for %s holds the candidate id and the link, and nothing else personal", (kind) => {
    const text = smsText(kind, ID, BASE);
    expect(text).toContain(ID);
    expect(text).toContain(linkFor(kind, BASE));
    const rest = text.replace(ID, "").replace(linkFor(kind, BASE), "");
    // No digits left: no marks, no rank, no date, no phone.
    expect(rest).not.toMatch(/\d/);
    expect(rest.toLowerCase()).not.toMatch(/marks|score|rank|percentile|selected|passed|failed|cut.?off/);
  });

  it.each(KINDS)("whatsapp template for %s carries only the id, the kind and the link", (kind) => {
    const m = whatsappMessage(kind, ID, BASE);
    expect(Object.keys(m.params).sort()).toEqual(["candidateId", "kind", "link"]);
    expect(m.params["candidateId"]).toBe(ID);
    expect(m.params["link"]).toBe(linkFor(kind, BASE));
  });
});

describe("what a snapshot entry earns", () => {
  it.each([
    ["provisional", false, "result"],
    ["provisional", true, "result"],
    ["final", false, "result"],
    ["correction", true, "result_corrected"],
    ["correction", false, null],
  ] as const)("%s revision, changed=%s gives %s", (revision, changed, expected) => {
    expect(kindForEntry(revision, changed)).toBe(expected);
  });

  it("selected candidates and reissues are urgent, the rest bulk", () => {
    expect(priorityFor("result", true)).toBe(5);
    expect(priorityFor("result", false)).toBe(1);
    expect(priorityFor("result_corrected", false)).toBe(1);
    expect(priorityFor("admit_card_reissued", false)).toBe(5);
  });
});

describe("channels", () => {
  it("opted in candidates start on whatsapp, everyone else on sms", () => {
    expect(primaryChannel(true)).toBe("whatsapp");
    expect(primaryChannel(false)).toBe("sms");
  });
  it("the other channel is never the same one", () => {
    expect(otherChannel("sms")).toBe("whatsapp");
    expect(otherChannel("whatsapp")).toBe("sms");
    expect(jobQueueFor("sms")).toBe("notify.sms");
    expect(jobQueueFor("whatsapp")).toBe("notify.whatsapp");
  });
  it("the confirmation deadline is the acceptance time plus the channel timeout", () => {
    expect(confirmByMs(1_000, 900_000)).toBe(901_000);
  });
});

describe("claiming a delivery job", () => {
  it.each([
    ["queued", null, "send"],
    ["sending", 1, "wait"],
    ["sending", 5.9, "wait"],
    ["sending", 6, "take_over"],
    ["sending", 60, "take_over"],
    ["sending", null, "wait"],
    ["accepted", 100, "done"],
    ["delivered", 100, "done"],
    ["unconfirmed", 100, "done"],
    ["failed", 100, "done"],
  ] as const)("status %s, %s seconds since sending: %s", (status, seconds, expected) => {
    expect(claimAction(status, seconds, 6)).toBe(expected);
  });
});

describe("circuit breaker", () => {
  it("opens after the limit of failures in a row and closes after a success", () => {
    const b = createBreaker(3, 30_000);
    b.failure(1000);
    b.failure(1000);
    expect(b.waitMs(1000)).toBe(0);
    b.failure(1000);
    expect(b.waitMs(1000)).toBe(30_000);
    expect(b.waitMs(11_000)).toBe(20_000);
    expect(b.waitMs(40_000)).toBe(0);
    b.failure(40_000);
    b.success();
    b.failure(40_000);
    b.failure(40_000);
    expect(b.waitMs(40_000)).toBe(0);
  });
});

describe("vendor key", () => {
  it("accepts only the exact key", () => {
    expect(sameKey("dev-only-vendor-key", "dev-only-vendor-key")).toBe(true);
    expect(sameKey("dev-only-vendor-kex", "dev-only-vendor-key")).toBe(false);
    expect(sameKey("short", "dev-only-vendor-key")).toBe(false);
    expect(sameKey(undefined, "dev-only-vendor-key")).toBe(false);
  });
});

describe("settings", () => {
  it("default to the plan values", () => {
    const s = loadNotifySettings({});
    expect(s.NOTIFY_SMS_RATE_PER_SECOND).toBe(100);
    expect(s.NOTIFY_WHATSAPP_TIMEOUT_MS).toBe(6 * 60 * 60 * 1000);
    expect(s.NOTIFY_SMS_TIMEOUT_MS).toBeLessThan(s.NOTIFY_WHATSAPP_TIMEOUT_MS);
    expect(s.NOTIFY_TAKEOVER_SECONDS * 1000).toBeGreaterThan(s.NOTIFY_VENDOR_TIMEOUT_MS);
  });
  it("trim the trailing slash of the public link and name the bad variable", () => {
    expect(loadNotifySettings({ PUBLIC_BASE_URL: "http://a.test//" }).PUBLIC_BASE_URL).toBe("http://a.test");
    expect(() => loadNotifySettings({ NOTIFY_PREFETCH: "0" })).toThrow(/NOTIFY_PREFETCH/);
  });
});
