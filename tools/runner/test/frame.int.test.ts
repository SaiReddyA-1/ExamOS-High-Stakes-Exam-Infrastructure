// The whole frame against a small fake stack on loopback: quiesce waits for busy queues,
// every component is reset, the scenario seeds ctx.world, the outside checks page the
// export, and the judge gives PASS or FAIL. No infrastructure needed.
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { assignmentHash } from "@ph/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signToken } from "../src/auth.js";
import { loadRunnerConfig, SERVICE_NAMES, SIMULATOR_NAMES } from "../src/config.js";
import type { AssignmentItem } from "../src/contract-shapes.js";
import { createRunnerEnv } from "../src/env.js";
import type { RunnerEnv } from "../src/env.js";
import { createLog } from "../src/log.js";
import { runScenario } from "../src/scenario.js";
import type { Scenario } from "../src/scenario.js";
import { formatScoreboard } from "../src/scoreboard.js";
import { probeCandidate, rememberCentres } from "../src/world.js";

const fake = {
  assignments: [] as AssignmentItem[],
  busyPolls: 0,
  resets: [] as string[],
  adminOpenToCandidates: false,
};

// Verifies HS256 with the default dev secret, like the services: anything else is "invalid".
function roleOf(authorization: string | undefined): string | null {
  const token = authorization?.replace(/^Bearer /, "");
  if (!token) return null;
  const [h, payload, sig] = token.split(".");
  if (!h || !payload || !sig || createHmac("sha256", "dev-only-jwt").update(`${h}.${payload}`).digest("base64url") !== sig) return "invalid";
  return (JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { role?: string }).role ?? null;
}

const failedLogins = new Map<string, number>();

function login(body: { candidateId?: string; dob?: string }): { status: number; body: unknown } {
  const id = body.candidateId ?? "";
  if ((failedLogins.get(id) ?? 0) >= 5) return { status: 429, body: { error: { code: "RATE_LIMITED", message: "too many", traceId: "t" } } };
  if (id === "C0000001" && body.dob === "1990-01-01") return { status: 200, body: { token: signToken({ sub: id, role: "candidate" }, "dev-only-jwt"), role: "candidate" } };
  failedLogins.set(id, (failedLogins.get(id) ?? 0) + 1);
  return { status: 401, body: { error: { code: "BAD_LOGIN", message: "no", traceId: "t" } } };
}

const seat = (candidateId: string, seatNo: number, seatType: AssignmentItem["seatType"] = "general"): AssignmentItem =>
  ({ candidateId, version: 1, centreId: "c1", shiftId: "S1", seatNo, seatType, status: "active", runId: "r1" });

function handle(path: string, method: string, query: URLSearchParams, role: string | null, body: unknown): { status: number; body: unknown } {
  const [, component, ...rest] = path.split("/");
  const route = `/${rest.join("/")}`;
  if (role === "invalid") return { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "bad token", traceId: "t" } } };
  if (component === "registration" && route === "/auth/login") return login(body as { candidateId?: string; dob?: string });
  if ((route.startsWith("/ops/") || route.startsWith("/control/")) && role === "candidate") {
    return { status: 403, body: { error: { code: "FORBIDDEN", message: "wrong role", traceId: "t" } } };
  }
  if (route.startsWith("/admin/") && role === "candidate" && !fake.adminOpenToCandidates) {
    return { status: 403, body: { error: { code: "FORBIDDEN", message: "wrong role", traceId: "t" } } };
  }
  if (route === "/ops/queues") {
    const busy = component === "allocation" && fake.busyPolls > 0;
    if (busy) fake.busyPolls--;
    return { status: 200, body: { queues: [
      { name: `${component}.events`, exists: true, ready: busy ? 5 : 0, unacked: 0, consumers: 1 },
      { name: `${component}.events.dlq`, exists: true, ready: 3, unacked: 0, consumers: 0 },
    ] } };
  }
  if (route === "/control/reset" && method === "POST") { fake.resets.push(component ?? ""); return { status: 200, body: { reset: true, tables: 0 } }; }
  if (route === "/ops/invariants") return { status: 200, body: [] };
  if (component === "allocation" && route === "/admin/allocation/assignments") {
    // pages of 2 to prove the runner follows nextCursor
    const start = Number(query.get("cursor") ?? 0);
    const items = fake.assignments.slice(start, start + 2);
    return { status: 200, body: { items, nextCursor: start + 2 < fake.assignments.length ? String(start + 2) : null } };
  }
  if (component === "allocation" && route === "/admin/allocation/unplaced") return { status: 200, body: { items: [{ candidateId: "C0000004", reason: "no seat", runId: "r1" }], nextCursor: null } };
  return { status: 404, body: { error: { code: "NOT_FOUND", message: "not found", traceId: "t" } } };
}

let server: Server;
let env: RunnerEnv;

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const r = handle(u.pathname, req.method ?? "GET", u.searchParams, roleOf(req.headers.authorization), text ? JSON.parse(text) : undefined);
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const vars: Record<string, string> = { QUIESCE_STABLE_MS: "300", QUIESCE_TIMEOUT_MS: "10000", DOCKER_SOCKET: "//./pipe/no-docker-here" };
  for (const s of SERVICE_NAMES) vars[`${s.toUpperCase()}_URL`] = `${base}/${s}/`;
  for (const s of SIMULATOR_NAMES) vars[`SIM_${s.toUpperCase()}_URL`] = `${base}/sim-${s}/`;
  env = createRunnerEnv(loadRunnerConfig(vars), createLog(false));
});

afterAll(() => {
  env.close();
  server.close();
});

const allocationScenario = (mustHold: Scenario["mustHold"]): Scenario => ({
  id: 2, title: "Allocation, rerun identical (fake)", level: "minimum", mustHold,
  async run(ctx) {
    rememberCentres(ctx.world, [{ centreId: "c1", name: "Centre 001", address: "1 College Road", district: "District 01", shifts: {
      S1: { general: 2, ground: 1, scribe: 0 }, S2: { general: 0, ground: 0, scribe: 0 }, S3: { general: 0, ground: 0, scribe: 0 } } }]);
    ctx.world.candidateIds.push("C0000001", "C0000002", "C0000003", "C0000004");
    const h = assignmentHash(await ctx.api.allocation.assignments({ status: "active" }));
    ctx.world.allocationRuns.push({ runId: "r1", kind: "full", storedHash: h, exportHash: h }, { runId: "r2", kind: "full", storedHash: h, exportHash: h });
    ctx.expect(ctx.world.allocationRuns.length === 2, "two runs recorded");
    return { faults: ["none (tight capacity)"], evidence: { assigned: 3 } };
  },
});

describe("scenario frame end to end", () => {
  it("waits for quiet queues, resets everything, and passes when the outside checks hold", async () => {
    fake.assignments = [seat("C0000001", 1), seat("C0000002", 2), seat("C0000003", 3, "ground")];
    fake.busyPolls = 3;
    fake.resets = [];
    const o = await runScenario(allocationScenario(["INV2", "INV3"]), env, 42, "small");
    expect(o.reasons).toEqual([]);
    expect(o.result).toBe("PASS");
    expect(fake.busyPolls).toBe(0);
    expect(new Set(fake.resets).size).toBe(13);
    const byId = Object.fromEntries(o.invariants.map((i) => [i.id, i.status]));
    expect(byId).toMatchObject({ INV2: "PASS", INV3: "PASS", INV1: "NA", INV10: "NA" });
    const text = formatScoreboard([o], { selector: "2", seed: 42, scale: "small", verbose: true });
    expect(text).toContain("2 hold, 0 fail, 8 n/a     PASS");
  });

  it("fails when the system overfills a centre, even though the scenario's own steps passed", async () => {
    fake.assignments = [seat("C0000001", 1), seat("C0000002", 2), seat("C0000003", 3)];
    const o = await runScenario(allocationScenario(["INV3"]), env, 42, "small");
    expect(o.result).toBe("FAIL");
    expect(o.reasons).toContain("INV2 FAIL");
    expect(o.invariants.find((i) => i.id === "INV2")?.evidence.find((e) => e.source === "runner-oracle")?.violations).toBe(1);
  });

  it("fails when a mustHold invariant could not be shown (n/a)", async () => {
    fake.assignments = [seat("C0000001", 1), seat("C0000002", 2), seat("C0000003", 3, "ground")];
    const o = await runScenario(allocationScenario(["INV2", "INV10"]), env, 42, "small");
    expect(o.result).toBe("FAIL");
    expect(o.reasons[0]).toContain("INV10 must hold but is n/a: no candidate pair");
  });

  it("probes cross-candidate access through the services (unknown routes answer 404)", async () => {
    fake.assignments = [seat("C0000001", 1), seat("C0000002", 2), seat("C0000003", 3, "ground")];
    const s: Scenario = {
      ...allocationScenario(["INV10"]),
      async run(ctx) {
        ctx.world.probe = { a: probeCandidate("C0000001", { dob: "1990-01-01" }), b: probeCandidate("C0000002", { dob: "1991-01-01", orderIds: ["o-b"] }) };
        return { faults: [], evidence: {} };
      },
    };
    const o = await runScenario(s, env, 42, "small");
    const inv10 = o.invariants.find((i) => i.id === "INV10");
    expect(inv10?.status, JSON.stringify(inv10)).toBe("PASS");
    expect(inv10?.evidence[0]?.checked).toBeGreaterThan(10);

    fake.adminOpenToCandidates = true;
    const broken = await runScenario(s, env, 42, "small");
    fake.adminOpenToCandidates = false;
    expect(broken.result).toBe("FAIL");
    expect(JSON.stringify(broken.invariants.find((i) => i.id === "INV10")?.evidence)).toContain("/admin/allocation/assignments answered 200");
  });
});
