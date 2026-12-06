import { pipeline } from "node:stream/promises";
import { Router } from "express";
import type pg from "pg";
import { clock, notFound, requireRole, storage } from "@ph/platform";
import { resultsForCandidate, type ReadDeps } from "../read/results.js";
import { cardStateOf, timelineOf, withResultLines } from "../read/status.js";

const ADMIT_CARDS_BUCKET = "admit-cards";

export function meRouter(deps: ReadDeps, pool: pg.Pool, progress: Parameters<typeof cardStateOf>[1]): Router {
  const router = Router();
  router.use("/me", requireRole("candidate"));

  router.get("/me/status", async (req, res) => {
    const candidateId = req.auth?.sub ?? "";
    const [stored, results] = await Promise.all([timelineOf(pool, candidateId), resultsForCandidate(deps, candidateId)]);
    const views = results.published ? results.revisions : [];
    const timeline = withResultLines(stored, views);
    const card = await cardStateOf(pool, progress, candidateId, stored.some((t) => t.type === "seat.assigned"));
    res.setHeader("Cache-Control", "no-store");
    res.json({ candidateId, now: clock.iso(), timeline, card });
  });

  router.get("/me/results", async (req, res) => {
    const results = await resultsForCandidate(deps, req.auth?.sub ?? "");
    res.setHeader("Cache-Control", "no-store");
    if (!results.published) return void res.json(results);
    res.json({ now: results.now, revisions: results.revisions });
  });

  // Streams the PDF of the one valid card. Object storage is never exposed: the bytes pass through here after the check.
  router.get("/me/admit-card/download", async (req, res) => {
    const candidateId = req.auth?.sub ?? "";
    const { rows } = await pool.query<{ object_key: string; version: number }>(
      "select object_key, version from cards where candidate_id = $1 and status = 'valid' and object_key is not null order by version desc limit 1",
      [candidateId],
    );
    const card = rows[0];
    if (card === undefined) throw notFound("CARD_NOT_FOUND", "no admit card is ready");
    let body;
    try {
      body = await storage.get(ADMIT_CARDS_BUCKET, card.object_key);
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (name === "NoSuchKey" || name === "NotFound") throw notFound("CARD_NOT_FOUND", "no admit card is ready");
      throw err;
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="admit-card-${candidateId}-v${card.version}.pdf"`);
    res.setHeader("Cache-Control", "no-store");
    await pipeline(body, res);
  });

  return router;
}
