import { createHash, createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  HttpError, conflict, logger, notFound, parse, requireApiKey, requireRole, signToken, clock,
} from "../../src/index.js";
import { authHeaders, startTestApp, tokenFor, type TestApp } from "./helpers.js";

let app: TestApp;

beforeAll(async () => {
  app = await startTestApp({
    routes: (a) => {
      a.get("/candidate-only", requireRole("candidate"), (req, res) => {
        res.json({ sub: req.auth?.sub, role: req.auth?.role });
      });
      a.get("/staff", requireRole("controller", "reviewer"), (_req, res) => {
        res.json({ ok: true });
      });
      a.get("/boom", () => {
        throw new Error("secret detail: password=hunter2");
      });
      a.get("/boom-async", async () => {
        await Promise.resolve();
        throw new TypeError("internal path C:\\secret");
      });
      a.get("/missing", () => {
        throw notFound("ORDER_NOT_FOUND", "order not found");
      });
      a.post("/blocked", () => {
        throw conflict("GATE_BLOCKED", "gate blocked", [{ gate: "x", detail: "y" }]);
      });
      a.get("/teapot", () => {
        throw new HttpError(418, "TEAPOT", "short and stout");
      });
      a.post("/validated", (req, res) => {
        res.json(parse(z.object({ n: z.number().int() }), req.body));
      });
      a.get("/log-line", (_req, res) => {
        logger.info({ marker: "from-route" }, "route log line");
        res.json({ ok: true });
      });
      a.get("/keyed", requireApiKey("hub-key-1", "hub-key-2"), (_req, res) => {
        res.json({ ok: true });
      });
      a.post("/signed", (req, res) => {
        const expected = createHmac("sha256", "dev-only-test-secret").update(req.rawBody).digest("hex");
        res.json({ rawSha: createHash("sha256").update(req.rawBody).digest("hex"), valid: req.header("x-signature") === expected, parsed: req.body as unknown });
      });
      a.get("/raw-empty", (req, res) => {
        res.json({ isBuffer: Buffer.isBuffer(req.rawBody), length: req.rawBody.length });
      });
      a.get("/orders/:orderId", (_req, res) => {
        res.json({ ok: true });
      });
    },
  });
});

afterAll(async () => {
  await app.close();
});

const get = (path: string, headers: Record<string, string> = {}): Promise<Response> => fetch(`${app.base}${path}`, { headers });

describe("requireRole", () => {
  it("returns 401 without a token, with a garbage token and with a wrong signature", async () => {
    expect((await get("/candidate-only")).status).toBe(401);
    expect((await get("/candidate-only", { authorization: "Bearer nonsense" })).status).toBe(401);
    expect((await get("/candidate-only", { authorization: "Basic abc" })).status).toBe(401);
    const forged = (await import("jsonwebtoken")).default.sign({ sub: "x", role: "candidate" }, "another-secret");
    expect((await get("/candidate-only", { authorization: `Bearer ${forged}` })).status).toBe(401);
  });

  it("returns 403 for the wrong role and passes for the right one, setting req.auth", async () => {
    const wrong = await get("/candidate-only", { authorization: `Bearer ${tokenFor("controller")}` });
    expect(wrong.status).toBe(403);
    expect(((await wrong.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");
    const ok = await get("/candidate-only", { authorization: `Bearer ${tokenFor("candidate", "C0000007")}` });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ sub: "C0000007", role: "candidate" });
    expect((await get("/staff", { authorization: `Bearer ${tokenFor("reviewer")}` })).status).toBe(200);
  });

  it("rejects a token with an unknown role and an expired token", async () => {
    const jwt = (await import("jsonwebtoken")).default;
    const badRole = jwt.sign({ sub: "x", role: "root" }, app.config.JWT_SECRET);
    expect((await get("/staff", { authorization: `Bearer ${badRole}` })).status).toBe(401);
    const expired = signToken({ sub: "x", role: "controller" }, -10);
    expect((await get("/staff", { authorization: `Bearer ${expired}` })).status).toBe(401);
  });

  it("rejects an unsigned (alg none) token", async () => {
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const body = Buffer.from(JSON.stringify({ sub: "x", role: "controller" })).toString("base64url");
    expect((await get("/staff", { authorization: `Bearer ${header}.${body}.` })).status).toBe(401);
  });
});

describe("requireApiKey", () => {
  it("accepts a listed key and rejects a missing or wrong one", async () => {
    expect((await get("/keyed")).status).toBe(401);
    expect((await get("/keyed", { "x-api-key": "nope" })).status).toBe(401);
    expect((await get("/keyed", { "x-api-key": "hub-key-2" })).status).toBe(200);
  });
});

describe("error handler", () => {
  it("turns an unknown error into 500 INTERNAL with no internals", async () => {
    for (const path of ["/boom", "/boom-async"]) {
      const res = await get(path);
      expect(res.status).toBe(500);
      const body = (await res.json()) as { error: { code: string; message: string; traceId: string } };
      expect(body.error.code).toBe("INTERNAL");
      expect(body.error.message).toBe("internal error");
      expect(JSON.stringify(body)).not.toMatch(/hunter2|secret/);
      expect(body.error.traceId).toBe(res.headers.get("x-trace-id"));
    }
  });

  it("maps HttpError, notFound and conflict with blockers", async () => {
    const nf = await get("/missing");
    expect(nf.status).toBe(404);
    expect(((await nf.json()) as { error: { code: string } }).error.code).toBe("ORDER_NOT_FOUND");
    const cf = await fetch(`${app.base}/blocked`, { method: "POST" });
    expect(cf.status).toBe(409);
    expect(((await cf.json()) as { error: { blockers: unknown[] } }).error.blockers).toEqual([{ gate: "x", detail: "y" }]);
    expect((await get("/teapot")).status).toBe(418);
  });

  it("gives 404 ROUTE_NOT_FOUND for an unknown path", async () => {
    const res = await get("/nothing-here");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("ROUTE_NOT_FOUND");
  });

  it("gives 400 VALIDATION for a zod failure and 400 BAD_JSON for broken JSON", async () => {
    const bad = await fetch(`${app.base}/validated`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"n":"x"}' });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("VALIDATION");
    const broken = await fetch(`${app.base}/validated`, { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" });
    expect(broken.status).toBe(400);
    expect(((await broken.json()) as { error: { code: string } }).error.code).toBe("BAD_JSON");
    const ok = await fetch(`${app.base}/validated`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"n":4}' });
    expect(await ok.json()).toEqual({ n: 4 });
  });
});

describe("health and tracing", () => {
  it("answers /health without a token", async () => {
    const res = await get("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", service: app.config.SERVICE_NAME });
  });

  it("generates a trace id, echoes a valid one and replaces an invalid one", async () => {
    const generated = (await get("/health")).headers.get("x-trace-id") ?? "";
    expect(generated).toMatch(/^[0-9a-f-]{36}$/);
    const echoed = await get("/health", { "x-trace-id": "trace-abc-12345" });
    expect(echoed.headers.get("x-trace-id")).toBe("trace-abc-12345");
    const replaced = await get("/health", { "x-trace-id": "bad id with spaces\t" });
    expect(replaced.headers.get("x-trace-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("puts the request trace id into the log line written inside the handler", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      await get("/log-line", { "x-trace-id": "trace-from-http-0001" });
    } finally {
      spy.mockRestore();
    }
    const entry = lines.map((l) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return undefined; } })
      .find((o) => o?.marker === "from-route");
    expect(entry).toBeDefined();
    expect(entry?.traceId).toBe("trace-from-http-0001");
    expect(entry?.service).toBe(app.config.SERVICE_NAME);
    expect(entry?.msg).toBe("route log line");
  });
});

describe("ops and control access", () => {
  it("needs the controller role on /ops and /control", async () => {
    for (const path of ["/ops/invariants", "/ops/queues", "/control/faults"]) {
      expect((await get(path)).status).toBe(401);
      expect((await get(path, { authorization: `Bearer ${tokenFor("candidate")}` })).status).toBe(403);
    }
    expect((await get("/ops/invariants", authHeaders("controller"))).status).toBe(200);
  });

  it("gives the clock its own helpers without touching real time", () => {
    const before = clock.realNow();
    expect(clock.realNow() - before).toBeLessThan(1000);
  });
});

describe("raw body for signatures", () => {
  it("keeps the exact bytes of a JSON body, so an HMAC over them verifies where re-serialising would not", async () => {
    // Odd spacing and key order: JSON.stringify(req.body) would give different bytes.
    const body = '{ "orderRef":"o-1",  "amountPaise": 50000, "attemptRef" : "a-1" }';
    const signature = createHmac("sha256", "dev-only-test-secret").update(body).digest("hex");
    const res = await fetch(`${app.base}/signed`, { method: "POST", headers: { "content-type": "application/json", "x-signature": signature }, body });
    const out = (await res.json()) as { rawSha: string; valid: boolean; parsed: unknown };
    expect(out.rawSha).toBe(createHash("sha256").update(body).digest("hex"));
    expect(out.valid).toBe(true);
    expect(out.parsed).toEqual({ orderRef: "o-1", amountPaise: 50000, attemptRef: "a-1" });
    const reserialised = createHmac("sha256", "dev-only-test-secret").update(JSON.stringify(out.parsed)).digest("hex");
    expect(reserialised).not.toBe(signature);
  });

  it("gives an empty buffer when there is no JSON body", async () => {
    expect(await (await get("/raw-empty")).json()).toEqual({ isBuffer: true, length: 0 });
  });
});

describe("request log", () => {
  async function linesDuring(fn: () => Promise<void>): Promise<Record<string, unknown>[]> {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      await fn();
      // The line is written on the response's finish event, which can come after the client has the body.
      await new Promise((r) => setTimeout(r, 150));
    } finally {
      spy.mockRestore();
    }
    return lines.flatMap((l) => { try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } }).filter((o) => o.msg === "request");
  }

  it("writes one line per request with method, route pattern, status and duration, and no path or body", async () => {
    const lines = await linesDuring(async () => {
      await get("/orders/C0000042-secret-token", { "x-trace-id": "trace-request-log-1" });
      await fetch(`${app.base}/signed`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"dob":"2000-05-17"}' });
    });
    const order = lines.find((l) => l.route === "/orders/:orderId");
    expect(order).toMatchObject({ method: "GET", route: "/orders/:orderId", status: 200, traceId: "trace-request-log-1" });
    expect(typeof order?.durationMs).toBe("number");
    const signed = lines.find((l) => l.route === "/signed");
    expect(signed).toMatchObject({ method: "POST", status: 200 });
    const text = JSON.stringify(lines);
    expect(text).not.toContain("secret-token");
    expect(text).not.toContain("2000-05-17");
  });

  it("logs errors and unmatched routes with their status, and keeps /health out of the info level", async () => {
    const lines = await linesDuring(async () => {
      await get("/missing");
      await get("/no-such-route");
      await get("/health");
    });
    expect(lines.find((l) => l.status === 404 && l.route === "unmatched")).toBeDefined();
    expect(lines.some((l) => l.route === "/missing" && l.status === 404)).toBe(true);
    expect(lines.some((l) => l.route === "/health")).toBe(false);
  });
});
