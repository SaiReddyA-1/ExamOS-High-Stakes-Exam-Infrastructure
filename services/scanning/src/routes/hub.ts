import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { scanningApi } from "@ph/contracts";
import { HttpError, notFound, parse, requireApiKey } from "@ph/platform";
import type { ScanDeps } from "../deps.js";
import { recordAttendance } from "../usecases/record-attendance.js";
import { createBatch } from "../usecases/create-batch.js";
import { batchView } from "../usecases/queries.js";
import { uploadSheet } from "../usecases/upload-sheet.js";

const UuidSchema = z.uuid();
const SheetRefSchema = z.string().min(1).max(200);
const CentreIdSchema = z.string().min(1).max(100);

/** An id that is not a uuid cannot name a batch: same 404 as an unknown one. */
function batchIdOf(req: Request): string {
  const parsed = UuidSchema.safeParse(req.params["batchId"]);
  if (!parsed.success) throw notFound("BATCH_NOT_FOUND", "no such batch");
  return parsed.data;
}

function sendUploadError(res: Response, err: unknown): boolean {
  if (err instanceof HttpError && err.code === "INGEST_BUSY") {
    res.setHeader("Retry-After", String(err.extra["retryAfterSeconds"] ?? 5));
  }
  return false;
}

/** Hub routes use X-Api-Key; attendance uses the centre key. */
export function hubRouter(deps: ScanDeps): Router {
  const router = Router();
  const hubAuth = requireApiKey(deps.cfg.HUB_API_KEY);

  router.post("/hub/batches", hubAuth, async (req, res) => {
    const body = parse(scanningApi.CreateBatchRequestSchema, req.body);
    const result = await createBatch(deps, body);
    res.status(result.created ? 201 : 200).json({ batchId: result.batchId, status: result.status, missing: result.missing });
  });

  router.get("/hub/batches/:batchId", hubAuth, async (req, res) => {
    res.json(await batchView(deps, batchIdOf(req)));
  });

  router.put("/hub/batches/:batchId/sheets/:sheetRef", hubAuth, async (req, res) => {
    const declared = req.header("content-length");
    try {
      const result = await uploadSheet(deps, {
        batchId: batchIdOf(req),
        sheetRef: parse(SheetRefSchema, req.params["sheetRef"]),
        body: req,
        declaredLength: declared === undefined ? undefined : Number(declared),
      });
      res.status(result.status).json(result.body);
    } catch (err) {
      sendUploadError(res, err);
      req.resume();
      throw err;
    }
  });

  router.post("/centres/:centreId/attendance", requireApiKey(deps.cfg.CENTRE_API_KEY), async (req, res) => {
    const centreId = parse(CentreIdSchema, req.params["centreId"]);
    const body = parse(scanningApi.AttendanceRequestSchema, req.body);
    if (body.records.length > 5000) throw new HttpError(400, "TOO_MANY_RECORDS", "at most 5000 records per request");
    res.json(await recordAttendance(deps, centreId, body.records));
  });

  return router;
}
