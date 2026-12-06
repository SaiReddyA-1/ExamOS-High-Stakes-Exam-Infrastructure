import { Router } from "express";
import type pg from "pg";
import { lookupApi } from "@ph/contracts";
import { HttpError, notFound, parse } from "@ph/platform";
import { clearFailures, recordFailure } from "../read/limiter.js";
import type { InvariantsSummary } from "../read/proof.js";
import { lookupPair, type ReadDeps } from "../read/results.js";

const TOKEN = /^[A-Za-z0-9_-]{22}$/;
const UNKNOWN = { valid: false, status: "unknown", cardVersion: null, candidateId: null, maskedName: null, centreName: null, shiftId: null, seatNo: null, reason: "no such card" };

interface VerifyRow {
  status: "valid" | "superseded" | "withdrawn";
  version: number;
  reason: string | null;
  candidate_id: string;
  masked_name: string | null;
  centre_name: string | null;
  shift_id: string | null;
  seat_no: number | null;
}

/** The public routes: result lookup, QR check, and the self-check summary for the proof page. All sit behind the edge rate limit. */
export function publicRouter(deps: ReadDeps, pool: pg.Pool, invariants: () => Promise<InvariantsSummary>): Router {
  const router = Router();

  router.post("/public/results/lookup", async (req, res) => {
    const body = parse(lookupApi.LookupRequestSchema, req.body);
    const outcome = await lookupPair(deps, body.candidateId, body.dob);
    if (outcome.kind === "blocked") {
      res.setHeader("Retry-After", String(deps.settings.LOOKUP_FAIL_WINDOW_SECONDS));
      throw new HttpError(429, "TOO_MANY_ATTEMPTS", "too many failed attempts for this id, try again later");
    }
    if (outcome.kind === "wrong") {
      await recordFailure(deps.settings, body.candidateId);
      // The same answer for an unknown id and a wrong date of birth.
      throw notFound("NOT_FOUND", "no result found for these details");
    }
    if (outcome.hadFailures) await clearFailures(body.candidateId);
    res.setHeader("Cache-Control", "no-store");
    res.json(outcome.body);
  });

  // The token is 128 random bits and works as the credential. An unknown and a malformed token get the same answer.
  router.get("/public/verify/:token", async (req, res) => {
    const token = String(req.params.token);
    res.setHeader("Cache-Control", "no-store");
    if (!TOKEN.test(token)) return void res.json(UNKNOWN);
    const { rows } = await pool.query<VerifyRow>(
      "select status, version, reason, candidate_id, masked_name, centre_name, shift_id, seat_no from cards where qr_token = $1",
      [token],
    );
    const card = rows[0];
    if (card === undefined) return void res.json(UNKNOWN);
    if (card.status !== "valid") {
      return void res.json({ ...UNKNOWN, status: card.status, cardVersion: card.version, reason: card.reason ?? card.status });
    }
    res.json({
      valid: true, status: "valid", cardVersion: card.version, candidateId: card.candidate_id, maskedName: card.masked_name,
      centreName: card.centre_name, shiftId: card.shift_id, seatNo: card.seat_no, reason: null,
    });
  });

  router.get("/public/invariants", async (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=5");
    res.json(await invariants());
  });

  return router;
}
