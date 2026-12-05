import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { registrationApi, Role } from "@ph/contracts";
import { emit, HttpError, logger, signToken } from "@ph/platform";
import { clearFailures, isBlocked, recordFailure, type LimiterSettings } from "../auth/login-limiter.js";
import { applications, staffUsers } from "../db/schema.js";
import { verifyPassword } from "../domain/password.js";

type LoginRequest = registrationApi.LoginRequest;
type LoginResponse = registrationApi.LoginResponse;

// Checked when the username is unknown, so a wrong user costs the same time as a wrong password.
const DUMMY_HASH = "scrypt$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000";

const sameText = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

interface Identity {
  id: string;
  sub: string;
  role: Role;
  departmentId?: string;
}

async function checkStaff(db: NodePgDatabase, username: string, password: string): Promise<Identity | undefined> {
  const [row] = await db.select().from(staffUsers).where(eq(staffUsers.username, username));
  const ok = await verifyPassword(password, row?.passwordHash ?? DUMMY_HASH);
  if (!row || !ok) return undefined;
  const identity: Identity = { id: username, sub: row.username, role: row.role as Role };
  if (row.departmentId !== null) identity.departmentId = row.departmentId;
  return identity;
}

async function checkCandidate(db: NodePgDatabase, candidateId: string, dob: string): Promise<Identity | undefined> {
  const [row] = await db.select({ dob: applications.dob }).from(applications).where(eq(applications.candidateId, candidateId));
  // The date of birth is the candidate's only secret here (a stated assumption): the limiter is what protects it.
  const ok = sameText(row?.dob ?? "0000-00-00", dob);
  return row && ok ? { id: candidateId, sub: candidateId, role: "candidate" } : undefined;
}

async function raiseSprayAlert(db: NodePgDatabase, settings: LimiterSettings): Promise<void> {
  await db.transaction(async (tx) => {
    await emit(tx, "ops.alert", 1, "login", {
      code: "LOGIN_SPRAY",
      severity: "warning",
      message: "failed logins across many different ids in one window",
      context: { distinctIds: settings.sprayAlertIds, windowSeconds: settings.windowSeconds },
    });
  });
}

const tooMany = (): HttpError => new HttpError(429, "TOO_MANY_ATTEMPTS", "too many failed attempts, try again later");

/** 401 with one body for an unknown id and a wrong secret; 429 once the limit for the id or the address is used up. */
export async function login(db: NodePgDatabase, settings: LimiterSettings, body: LoginRequest, ip: string): Promise<LoginResponse> {
  const id = "username" in body ? body.username : body.candidateId;
  if (await isBlocked(settings, id, ip)) throw tooMany();
  const identity = "username" in body ? await checkStaff(db, body.username, body.password) : await checkCandidate(db, body.candidateId, body.dob);
  if (!identity) {
    const alert = await recordFailure(settings, id, ip);
    if (alert) await raiseSprayAlert(db, settings);
    logger.warn({}, "login failed");
    throw new HttpError(401, "INVALID_CREDENTIALS", "wrong id or secret");
  }
  await clearFailures(id);
  const claims = identity.departmentId === undefined ? { sub: identity.sub, role: identity.role } : { sub: identity.sub, role: identity.role, departmentId: identity.departmentId };
  return { token: signToken(claims), role: identity.role };
}
