import { Router } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { allocationApi, PageQuerySchema } from "@ph/contracts";
import { parse, requireRole } from "@ph/platform";
import { putCentres } from "../usecases/put-centres.js";
import { startFullRun } from "../usecases/start-run.js";
import { verifyAllocation } from "../usecases/verify.js";
import { exportAssignments, exportUnplaced, getRun, listCentres, listRuns, occupancy } from "../usecases/views.js";

const IdempotencyKeySchema = z.string().min(1).max(200);

/** Controller routes. Thin: validate, call a use case, send the result. */
export function adminRouter(db: NodePgDatabase): Router {
  const r = Router();
  r.use(requireRole("controller"));

  r.put("/centres", async (req, res) => {
    const body = parse(allocationApi.PutCentresRequestSchema, req.body);
    const saved = await putCentres(db, body.centres);
    res.json({ ...(await listCentres(db)), saved });
  });
  r.get("/centres", async (_req, res) => {
    res.json(await listCentres(db));
  });

  r.post("/allocation/runs", async (req, res) => {
    const body = parse(allocationApi.StartRunRequestSchema, req.body ?? {});
    const header = req.header("idempotency-key");
    const key = header === undefined ? undefined : parse(IdempotencyKeySchema, header);
    const { runId } = await startFullRun(db, { ...(body.seed !== undefined ? { seed: body.seed } : {}), ...(key !== undefined ? { idempotencyKey: key } : {}) });
    res.status(202).location(`/admin/allocation/runs/${runId}`).json({ runId, statusUrl: `/admin/allocation/runs/${runId}` });
  });
  r.get("/allocation/runs", async (_req, res) => {
    res.json(await listRuns(db));
  });
  r.get("/allocation/runs/:runId", async (req, res) => {
    const runId = parse(z.uuid(), req.params.runId);
    res.json(await getRun(db, runId));
  });

  r.post("/allocation/verify", async (_req, res) => {
    res.json(await verifyAllocation(db));
  });
  r.get("/allocation/occupancy", async (_req, res) => {
    res.json(await occupancy(db));
  });

  r.get("/allocation/assignments", async (req, res) => {
    res.json(await exportAssignments(db, parse(allocationApi.AssignmentsQuerySchema, req.query)));
  });
  r.get("/allocation/unplaced", async (req, res) => {
    res.json(await exportUnplaced(db, parse(PageQuerySchema, req.query)));
  });
  return r;
}
