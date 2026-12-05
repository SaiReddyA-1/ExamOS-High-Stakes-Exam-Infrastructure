import { Router } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { maskName } from "../domain/card.js";

const TOKEN = /^[A-Za-z0-9_-]{22}$/;

interface VerifyRow extends Record<string, unknown> {
  status: "valid" | "superseded" | "withdrawn";
  version: number;
  invalid_reason: string | null;
  candidate_id: string;
  name: string | null;
  centre_name: string | null;
  shift_id: string | null;
  seat_no: number | null;
}

const UNKNOWN = { valid: false, status: "unknown", cardVersion: null, candidateId: null, maskedName: null, centreName: null, shiftId: null, seatNo: null, reason: "no such card" };

/**
 * The QR check. Public on purpose: the token is 128 random bits, so it works as the credential. An unknown token and a
 * malformed one get the same answer. A card that is no longer valid says so and shows nothing about the candidate.
 */
export function publicRouter(db: NodePgDatabase): Router {
  const router = Router();
  router.get("/public/verify/:token", async (req, res) => {
    const token = String(req.params.token);
    if (!TOKEN.test(token)) return void res.json(UNKNOWN);
    const { rows } = await db.execute<VerifyRow>(sql`
      select a.status, a.version, a.invalid_reason, a.candidate_id, c.name, s.centre_name, s.shift_id, s.seat_no
      from admit_cards a
      left join candidates c on c.candidate_id = a.candidate_id
      left join seats s on s.candidate_id = a.candidate_id
      where a.qr_token = ${token}`);
    const card = rows[0];
    if (card === undefined) return void res.json(UNKNOWN);
    if (card.status !== "valid") {
      return void res.json({ ...UNKNOWN, status: card.status, cardVersion: card.version, reason: card.invalid_reason ?? card.status });
    }
    res.json({
      valid: true,
      status: "valid",
      cardVersion: card.version,
      candidateId: card.candidate_id,
      maskedName: maskName(card.name ?? ""),
      centreName: card.centre_name,
      shiftId: card.shift_id,
      seatNo: card.seat_no,
      reason: null,
    });
  });
  return router;
}
