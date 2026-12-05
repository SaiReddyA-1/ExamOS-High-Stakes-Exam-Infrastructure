import { randomUUID } from "node:crypto";
import amqplib from "amqplib";
import { beforeEach, describe, expect, it } from "vitest";
import { controllerToken, http, resetRegistration, urls, waitFor } from "./helpers.js";

const body = (overrides: Record<string, unknown> = {}) => ({
  name: "Test Applicant", dob: "1995-04-12", phone: "9000012345", whatsappOptIn: true,
  districtPrefs: ["District 01", "District 02", "District 03"], needs: { groundFloor: false, scribe: false },
  postPrefs: ["P01"], feeCategory: "general", ...overrides,
});

const apply = (key: string, b: unknown = body(), extra: Record<string, string> = {}) =>
  http("POST", `${urls.registration}/applications`, { headers: { "idempotency-key": key, ...extra }, body: b });

// A minimal PNG (1x1) and a JPEG start, enough for the magic-byte check.
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082", "hex");

beforeEach(async () => {
  await resetRegistration();
});

describe("applications", () => {
  it("creates a candidate with a token, and the same Idempotency-Key returns the same candidate", async () => {
    const key = `test-${randomUUID()}`;
    const first = await apply(key);
    expect(first.status).toBe(201);
    expect(first.body.candidateId).toMatch(/^C\d{7}$/);
    const again = await apply(key);
    expect(again.status).toBe(201);
    expect(again.body.candidateId).toBe(first.body.candidateId);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    const mine = await http("GET", `${urls.registration}/me/application`, { token: first.body.token });
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ candidateId: first.body.candidateId, status: "submitted", photoVersion: 1, feeCategory: "general" });
  });

  it("20 concurrent submits with one key make one application", async () => {
    const key = `test-${randomUUID()}`;
    const replies = await Promise.all(Array.from({ length: 20 }, () => apply(key)));
    expect(new Set(replies.map((r) => r.body.candidateId)).size).toBe(1);
    expect(replies.every((r) => r.status === 201)).toBe(true);
  });

  it("the same key with a different body is refused with 409 IDEMPOTENCY_KEY_REUSED", async () => {
    const key = `test-${randomUUID()}`;
    await apply(key);
    const other = await apply(key, body({ name: "Someone Else" }));
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("needs an Idempotency-Key and a valid body", async () => {
    const none = await http("POST", `${urls.registration}/applications`, { body: body() });
    expect(none.status).toBe(400);
    const bad = await apply(`test-${randomUUID()}`, { name: "x" });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("VALIDATION");
  });

  it("a candidate sees only their own application, and no token means 401", async () => {
    const a = await apply(`test-${randomUUID()}`);
    const b = await apply(`test-${randomUUID()}`, body({ name: "Second Applicant" }));
    const mineA = await http("GET", `${urls.registration}/me/application`, { token: a.body.token });
    const mineB = await http("GET", `${urls.registration}/me/application`, { token: b.body.token });
    expect(mineA.body.candidateId).not.toBe(mineB.body.candidateId);
    expect(mineB.body.name).toBe("Second Applicant");
    expect((await http("GET", `${urls.registration}/me/application`)).status).toBe(401);
  });
});

describe("login", () => {
  it("logs a candidate in with the date of birth and staff with the seeded password", async () => {
    const created = await apply(`test-${randomUUID()}`);
    const candidate = await http("POST", `${urls.registration}/auth/login`, { body: { candidateId: created.body.candidateId, dob: "1995-04-12" } });
    expect(candidate.status).toBe(200);
    expect(candidate.body.role).toBe("candidate");
    const staff = await http("POST", `${urls.registration}/auth/login`, { body: { username: "controller", password: "dev-only-controller" } });
    expect(staff.status).toBe(200);
    expect(staff.body.role).toBe("controller");
    const dept = await http("POST", `${urls.registration}/auth/login`, { body: { username: "dept1", password: "dev-only-dept1" } });
    expect(dept.body.role).toBe("department");
  });

  it("answers an unknown id and a wrong secret with the same 401 body", async () => {
    const created = await apply(`test-${randomUUID()}`);
    const wrong = await http("POST", `${urls.registration}/auth/login`, { body: { candidateId: created.body.candidateId, dob: "2000-01-01" } });
    const unknown = await http("POST", `${urls.registration}/auth/login`, { body: { candidateId: "C9999999", dob: "2000-01-01" } });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.code).toBe(unknown.body.error.code);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it("the 6th wrong attempt for one id gets 429, even with the right secret", async () => {
    const created = await apply(`test-${randomUUID()}`);
    const id = created.body.candidateId as string;
    for (let i = 0; i < 5; i += 1) {
      const r = await http("POST", `${urls.registration}/auth/login`, { body: { candidateId: id, dob: `2000-01-0${i + 1}` } });
      expect(r.status).toBe(401);
    }
    const sixth = await http("POST", `${urls.registration}/auth/login`, { body: { candidateId: id, dob: "1995-04-12" } });
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe("TOO_MANY_ATTEMPTS");
  });
});

describe("photo", () => {
  it("stores a new version, announces photo.updated, and refuses non-images and oversize files", async () => {
    const created = await apply(`test-${randomUUID()}`);
    const traceId = `photo-trace-${randomUUID()}`;
    const ok = await fetch(`${urls.registration}/me/photo`, {
      method: "PUT", headers: { authorization: `Bearer ${created.body.token}`, "content-type": "image/png", "x-trace-id": traceId }, body: PNG,
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ photoVersion: 2 });
    const trace = await http("GET", `${urls.registration}/ops/trace/${traceId}`, { token: controllerToken() });
    expect((trace.body.outbox as { type: string }[]).filter((e) => e.type === "photo.updated")).toHaveLength(1);
    const text = await fetch(`${urls.registration}/me/photo`, {
      method: "PUT", headers: { authorization: `Bearer ${created.body.token}`, "content-type": "image/png" }, body: Buffer.from("not an image at all"),
    });
    expect(text.status).toBe(415);
    const big = await fetch(`${urls.registration}/me/photo`, {
      method: "PUT", headers: { authorization: `Bearer ${created.body.token}`, "content-type": "image/png" }, body: Buffer.concat([PNG, Buffer.alloc(210 * 1024)]),
    });
    expect(big.status).toBe(413);
    const mine = await http("GET", `${urls.registration}/me/application`, { token: created.body.token });
    expect(mine.body.photoVersion).toBe(2);
  });
});

async function publishFeePaid(candidateId: string, traceId: string): Promise<void> {
  const conn = await amqplib.connect(process.env["RABBITMQ_URL"] ?? "");
  try {
    const ch = await conn.createConfirmChannel();
    const id = randomUUID();
    const envelope = {
      id, type: "fee.paid", version: 1, occurredAt: "2026-12-06T10:00:00.000Z", producer: "payments", traceId, subject: candidateId,
      payload: { candidateId, orderId: randomUUID(), attemptId: randomUUID(), amountPaise: 50000, method: "gateway", gatewayTxnId: "gtx_test" },
    };
    ch.publish("ph.events", "fee.paid.v1", Buffer.from(JSON.stringify(envelope)), { persistent: true, messageId: id, headers: { "x-trace-id": traceId } });
    await ch.waitForConfirms();
  } finally {
    await conn.close();
  }
}

describe("fee.paid", () => {
  it("confirms the application once, even when fee.paid arrives twice with different event ids", async () => {
    const created = await apply(`test-${randomUUID()}`);
    const traceId = `fee-trace-${randomUUID()}`;
    await publishFeePaid(created.body.candidateId, traceId);
    await publishFeePaid(created.body.candidateId, traceId);
    await waitFor(async () => (await http("GET", `${urls.registration}/me/application`, { token: created.body.token })).body.status === "confirmed");
    await waitFor(async () => {
      const trace = await http("GET", `${urls.registration}/ops/trace/${traceId}`, { token: controllerToken() });
      return (trace.body.inbox as unknown[]).length === 2;
    });
    const trace = await http("GET", `${urls.registration}/ops/trace/${traceId}`, { token: controllerToken() });
    expect((trace.body.outbox as { type: string }[]).filter((e) => e.type === "application.confirmed")).toHaveLength(1);
    const mine = await http("GET", `${urls.registration}/me/application`, { token: created.body.token });
    expect(mine.body.confirmedAt).not.toBeNull();
  });
});

describe("bulk applicants", () => {
  it("creates 5,000 confirmed applicants and the outbox drains", async () => {
    const traceId = `bulk-trace-${randomUUID()}`;
    const res = await http("POST", `${urls.registration}/control/bulk-applicants`, {
      token: controllerToken(), headers: { "x-trace-id": traceId },
      body: { count: 5000, seed: 42, groundPercent: 5, scribePercent: 1, districts: ["District 01", "District 02", "District 03", "District 04"], posts: ["P01", "P02"] },
      timeoutMs: 120_000,
    });
    expect(res.status).toBe(200);
    expect(res.body.created).toBe(5000);
    await waitFor(async () => {
      const trace = await http("GET", `${urls.registration}/ops/trace/${traceId}`, { token: controllerToken(), timeoutMs: 60_000 });
      const out = trace.body.outbox as { type: string; publishedAt: string | null }[];
      return out.length === 5000 && out.every((e) => e.type === "application.confirmed" && e.publishedAt !== null);
    }, 120_000, 1000);
    const again = await http("POST", `${urls.registration}/control/bulk-applicants`, {
      token: controllerToken(),
      body: { count: 10, seed: 42, groundPercent: 5, scribePercent: 1, districts: ["District 01"], posts: ["P01"] },
    });
    expect(again.body.created).toBe(0);
  }, 300_000);
});
