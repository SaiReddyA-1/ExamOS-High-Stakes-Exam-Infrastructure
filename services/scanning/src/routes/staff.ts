import { Router } from "express";
import { z } from "zod";
import { scanningApi, ShiftIdSchema } from "@ph/contracts";
import { notFound, parse, requireRole, storage } from "@ph/platform";
import { BUCKET } from "../config.js";
import type { ScanDeps } from "../deps.js";
import { closeIntake, intakeView } from "../usecases/intake.js";
import { batchView, exportManifest, exportSheets, listBatches } from "../usecases/queries.js";
import { getReviewSheet, listReviewQueue, resolveReview } from "../usecases/review.js";

const UuidSchema = z.uuid();

function sheetIdOf(raw: unknown): string {
  const parsed = UuidSchema.safeParse(raw);
  if (!parsed.success) throw notFound("REVIEW_NOT_FOUND", "no such review item");
  return parsed.data;
}

/** Controller and reviewer routes: review, intake, batches and the exports the runner reads. */
export function staffRouter(deps: ScanDeps): Router {
  const router = Router();
  const review = requireRole("reviewer", "controller");
  const controller = requireRole("controller");

  router.get("/review/queue", review, async (_req, res) => {
    const rows = await listReviewQueue(deps);
    res.json({ items: rows.map((r) => ({ sheetId: r.sheet_id, candidateId: r.candidate_id, shiftId: r.shift_id, reason: r.reason, status: r.status })) });
  });

  router.get("/review/sheets/:sheetId", review, async (req, res) => {
    const r = await getReviewSheet(deps, sheetIdOf(req.params["sheetId"]));
    res.json({
      sheetId: r.sheet_id, candidateId: r.candidate_id, shiftId: r.shift_id, reason: r.reason, status: r.status,
      partial: r.partial, lowConfidence: r.low_confidence, imagePath: `/review/sheets/${r.sheet_id}/image`,
    });
  });

  // The image streams through the service after the role check; storage is never exposed.
  router.get("/review/sheets/:sheetId/image", review, async (req, res) => {
    const r = await getReviewSheet(deps, sheetIdOf(req.params["sheetId"]));
    res.setHeader("Content-Type", "application/octet-stream");
    (await storage.get(BUCKET, r.object_key)).pipe(res);
  });

  router.post("/review/sheets/:sheetId/resolve", review, async (req, res) => {
    const body = parse(scanningApi.ResolveSheetRequestSchema, req.body);
    const out = await resolveReview(deps, sheetIdOf(req.params["sheetId"]), body, req.auth?.sub ?? "unknown");
    res.json(out);
  });

  router.get("/admin/batches", controller, async (_req, res) => {
    res.json(await listBatches(deps));
  });

  router.get("/admin/batches/:batchId", controller, async (req, res) => {
    const id = UuidSchema.safeParse(req.params["batchId"]);
    if (!id.success) throw notFound("BATCH_NOT_FOUND", "no such batch");
    res.json(await batchView(deps, id.data));
  });

  router.get("/admin/intake/:shiftId", controller, async (req, res) => {
    res.json(await intakeView(deps, parse(ShiftIdSchema, req.params["shiftId"])));
  });

  router.post("/admin/intake/:shiftId/close", controller, async (req, res) => {
    res.json(await closeIntake(deps, parse(ShiftIdSchema, req.params["shiftId"])));
  });

  router.get("/admin/sheets", controller, async (req, res) => {
    const q = parse(scanningApi.SheetsQuerySchema, req.query);
    res.json(await exportSheets(deps, q));
  });

  router.get("/admin/manifest", controller, async (req, res) => {
    const q = parse(scanningApi.ManifestQuerySchema, req.query);
    const id = UuidSchema.safeParse(q.batchId);
    if (!id.success) throw notFound("BATCH_NOT_FOUND", "no such batch");
    res.json(await exportManifest(deps, id.data));
  });

  return router;
}
