import { Router } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { admitcardApi } from "@ph/contracts";
import { notFound, parse, requireRole } from "@ph/platform";
import { getRun, listRuns, startRun } from "../usecases/runs.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CardRow extends Record<string, unknown> {
  card_id: string;
  candidate_id: string;
  version: number;
  status: admitcardApi.CardExportItem["status"];
  qr_token: string;
  object_key: string;
  assignment_version: number;
  photo_version: number;
}

function decodeCursor(cursor: string | undefined): { candidateId: string; version: number } {
  if (cursor === undefined) return { candidateId: "", version: 0 };
  const [candidateId, version] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const v = Number(version);
  if (candidateId === undefined || !Number.isInteger(v)) throw notFound("CURSOR_NOT_FOUND", "cursor is not valid");
  return { candidateId, version: v };
}

const encodeCursor = (row: CardRow): string => Buffer.from(`${row.candidate_id}|${row.version}`, "utf8").toString("base64url");

export function adminRouter(db: NodePgDatabase): Router {
  const router = Router();
  router.use("/admin", requireRole("controller"));

  router.post("/admin/admit-cards/runs", async (_req, res) => {
    const { runId, total } = await startRun(db);
    res.status(202).json({ runId, total, statusUrl: `/admin/admit-cards/runs/${runId}` });
  });

  router.get("/admin/admit-cards/runs", async (_req, res) => {
    res.json({ items: await listRuns(db) });
  });

  router.get("/admin/admit-cards/runs/:runId", async (req, res) => {
    const runId = String(req.params.runId);
    const run = UUID.test(runId) ? await getRun(db, runId) : null;
    if (run === null) throw notFound("RUN_NOT_FOUND", "run not found");
    res.json(run);
  });

  router.get("/admin/admit-cards/cards", async (req, res) => {
    const { cursor, limit } = parse(admitcardApi.CardsQuerySchema, req.query);
    const after = decodeCursor(cursor);
    const { rows } = await db.execute<CardRow>(sql`
      select card_id, candidate_id, version, status, qr_token, object_key, assignment_version, photo_version
      from admit_cards
      where (candidate_id, version) > (${after.candidateId}, ${after.version})
      order by candidate_id, version
      limit ${limit + 1}`);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    res.json({
      items: page.map((r) => ({
        cardId: r.card_id,
        candidateId: r.candidate_id,
        version: r.version,
        status: r.status,
        qrToken: r.qr_token,
        objectKey: r.object_key,
        assignmentVersion: r.assignment_version,
        photoVersion: r.photo_version,
      })),
      nextCursor: rows.length > limit && last !== undefined ? encodeCursor(last) : null,
    });
  });

  return router;
}
