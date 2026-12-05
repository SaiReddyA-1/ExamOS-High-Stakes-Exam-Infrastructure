import { Router, type Express, type NextFunction, type Request, type Response } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { CandidateIdSchema, MarkingSchemeSchema, ShiftIdSchema, scoringApi } from "@ph/contracts";
import { HttpError, conflict, notFound, parse, requireRole } from "@ph/platform";
import type { ScoringConfig } from "../config.js";
import { publishedVersions } from "../db/keys.js";
import { RuleError } from "../domain/errors.js";
import { candidateMarks, normalisationVersion, scoresPage } from "../usecases/exports.js";
import { putProvisionalKey, reviseKey } from "../usecases/keys.js";
import { listPipeline, retryPipeline } from "../usecases/pipeline-admin.js";
import { approveRevision, getRevision, listRevisions, requestRevision } from "../usecases/revisions.js";

// Audit D1: `baseVersion` protects a key revision from a double submit. Optional, so callers written against the
// frozen request shape keep working; `marking` lets a revision change the marking scheme (data, never code).
const KeyRevisionBodySchema = scoringApi.KeyRevisionRequestSchema.extend({
  baseVersion: z.number().int().positive().optional(),
  marking: MarkingSchemeSchema.optional(),
});
const PositiveIntSchema = z.coerce.number().int().positive();

/** A RuleError from the domain is a 400 with its own code (bad key, bad decimal). */
function ruleErrors(err: unknown, _req: Request, _res: Response, next: NextFunction): void {
  next(err instanceof RuleError ? new HttpError(400, err.code, err.message) : err);
}

function revisionView(r: Awaited<ReturnType<typeof getRevision>>) {
  return {
    revisionNo: r.revisionNo, kind: r.kind, reason: r.reason, status: r.status, publishAt: r.publishAt,
    entryCount: r.entryCount, supersedes: r.supersedes, changedCount: r.changedCount, keyVersions: r.keyVersions,
    normalisationVersion: r.normalisationVersion, snapshot: { objectKey: r.snapshotKey, sha256: r.snapshotSha256 },
  };
}

function keyRoutes(db: NodePgDatabase, config: ScoringConfig): Router {
  const r = Router();
  r.put("/admin/keys/:shiftId/provisional", requireRole("controller"), async (req, res) => {
    const shiftId = parse(ShiftIdSchema, req.params.shiftId);
    const body = parse(scoringApi.PutProvisionalKeyRequestSchema, req.body);
    const out = await putProvisionalKey(db, { shiftId, items: body.items, marking: body.marking }, config.RESCORE_CHUNK_SIZE);
    res.status(out.created ? 201 : 200).json(out);
  });
  r.post("/admin/keys/:shiftId/revisions", requireRole("controller"), async (req, res) => {
    const shiftId = parse(ShiftIdSchema, req.params.shiftId);
    const body = parse(KeyRevisionBodySchema, req.body);
    const out = await reviseKey(db, { shiftId, ...body, marking: body.marking, baseVersion: body.baseVersion }, config.RESCORE_CHUNK_SIZE);
    res.status(201).json(out);
  });
  // Published key versions are public information for every signed-in role (candidates read them to object).
  r.get("/keys/:shiftId", requireRole("candidate", "controller", "reviewer", "helpdesk", "department"), async (req, res) => {
    const shiftId = parse(ShiftIdSchema, req.params.shiftId);
    const versions = await publishedVersions(db, shiftId);
    res.json({ shiftId, versions });
  });
  return r;
}

function revisionRoutes(db: NodePgDatabase, config: ScoringConfig): Router {
  const r = Router();
  r.use("/admin", requireRole("controller"));
  r.post("/admin/revisions", async (req, res) => {
    const body = parse(scoringApi.CreateRevisionRequestSchema, req.body);
    const out = await requestRevision(db, body.kind, body.reason);
    res.status(202).json({ runId: out.runId, created: out.created, statusUrl: "/admin/pipeline" });
  });
  r.get("/admin/revisions", async (_req, res) => {
    res.json({ items: (await listRevisions(db)).map(revisionView) });
  });
  r.get("/admin/revisions/:no", async (req, res) => {
    const rev = await getRevision(db, parse(PositiveIntSchema, req.params.no));
    res.json({ ...revisionView(rev), gateEvidence: rev.gateEvidence ?? null });
  });
  r.post("/admin/revisions/:no/approve", async (req, res) => {
    const no = parse(PositiveIntSchema, req.params.no);
    const body = parse(scoringApi.ApproveRevisionRequestSchema, req.body);
    res.json(revisionView(await approveRevision(db, no, body.publishAt, config.PUBLISH_MIN_LEAD_MS)));
  });
  r.get("/admin/pipeline", async (_req, res) => {
    res.json({ items: await listPipeline(db) });
  });
  r.post("/admin/pipeline/:id/retry", async (req, res) => {
    const id = parse(z.uuid(), req.params.id);
    res.status(202).json(await retryPipeline(db, id));
  });
  return r;
}

function exportRoutes(db: NodePgDatabase): Router {
  const r = Router();
  r.use("/admin", requireRole("controller"));
  r.get("/admin/scores", async (req, res) => {
    res.json(await scoresPage(db, parse(scoringApi.ScoresQuerySchema, req.query)));
  });
  r.get("/admin/normalisation/versions/:version", async (req, res) => {
    res.json(await normalisationVersion(db, parse(PositiveIntSchema, req.params.version)));
  });
  r.get("/admin/candidates/:candidateId/marks", async (req, res) => {
    const id = CandidateIdSchema.safeParse(req.params.candidateId);
    if (!id.success) throw notFound("CANDIDATE_NOT_FOUND", "no marks for this candidate");
    res.json(await candidateMarks(db, id.data));
  });
  r.post("/admin/normalisation/versions", () => {
    throw conflict("NOT_AVAILABLE", "manual normalisation versions arrive with the correction workflow");
  });
  return r;
}

/** Every scoring route. There is no route that returns marks, ranks or selection to role candidate (B4). */
export function mountRoutes(app: Express, deps: { db: NodePgDatabase; config: ScoringConfig }): void {
  app.use(keyRoutes(deps.db, deps.config));
  app.use(revisionRoutes(deps.db, deps.config));
  app.use(exportRoutes(deps.db));
  app.use(ruleErrors);
}
