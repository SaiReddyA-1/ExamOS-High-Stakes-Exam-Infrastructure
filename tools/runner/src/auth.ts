// HS256 tokens signed with the shared JWT_SECRET, so the runner can call /admin, /ops
// and /control routes as a controller and candidate routes as a given candidate.
// No exp or iat claims: the runner never reads the wall clock (see time.ts).
import { createHmac } from "node:crypto";
import type { Role } from "./contract-shapes.js";

const b64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");

export interface Claims { sub: string; role: Role; departmentId?: string }

export function signToken(claims: Claims, secret: string): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify(claims));
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}
