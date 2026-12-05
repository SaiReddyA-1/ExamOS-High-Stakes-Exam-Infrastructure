import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { AuthClaimsSchema, type AuthClaims, type Role } from "@ph/contracts";
import { clock } from "../clock.js";
import { forbidden, unauthorized } from "./errors.js";

export type { Role };
export type Auth = AuthClaims;

declare global {
  // Express documents this augmentation as the way to add request fields.
  namespace Express {
    interface Request {
      auth?: AuthClaims;
    }
  }
}

let secret: string | undefined;

export function initAuth(jwtSecret: string): void {
  secret = jwtSecret;
}

function requireSecret(): string {
  if (!secret) throw new Error("auth is not initialised");
  return secret;
}

/** Signs an HS256 token. `iat` and `exp` follow the business clock so the test clock can expire tokens. */
export function signToken(claims: AuthClaims, ttlSeconds = 8 * 3600): string {
  const iat = Math.floor(clock.now().getTime() / 1000);
  return jwt.sign({ ...claims, iat, exp: iat + ttlSeconds }, requireSecret(), { algorithm: "HS256" });
}

export function verifyToken(token: string): AuthClaims | undefined {
  try {
    const decoded = jwt.verify(token, requireSecret(), {
      algorithms: ["HS256"],
      clockTimestamp: Math.floor(clock.now().getTime() / 1000),
    });
    const parsed = AuthClaimsSchema.safeParse(decoded);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** 401 without a valid token, 403 with the wrong role. Sets req.auth. */
export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    const header = req.header("authorization");
    const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
    const claims = token ? verifyToken(token) : undefined;
    if (!claims) return next(unauthorized());
    if (!roles.includes(claims.role)) return next(forbidden());
    req.auth = claims;
    next();
  };
}

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** For hubs and centres: X-Api-Key compared in constant time against the accepted keys. */
export function requireApiKey(...accepted: string[]): RequestHandler {
  return (req, _res, next) => {
    const key = req.header("x-api-key");
    if (!key || !accepted.some((k) => sameSecret(key, k))) return next(unauthorized("a valid API key is required"));
    next();
  };
}
