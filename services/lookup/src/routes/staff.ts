import { Router } from "express";
import type pg from "pg";
import { lookupApi } from "@ph/contracts";
import { clock, forbidden, notFound, parse, requireRole } from "@ph/platform";
import { publishedRevisions } from "../domain/gate.js";
import { resultsForCandidate, type ReadDeps } from "../read/results.js";
import { timelineOf, withResultLines } from "../read/status.js";

const SELECTIONS_LIMIT = 50_000;
const CHANGES_LIMIT = 1_000;

interface HelpdeskRow {
  masked_name: string;
  masked_phone: string;
}

/** Helpdesk view and department lists. Both read through the same gate as candidates. */
export function staffRouter(deps: ReadDeps, pool: pg.Pool): Router {
  const router = Router();

  // Masked name and phone, the timeline, and one access log row per look. Marks and ranks are not shown to staff here.
  router.get("/helpdesk/candidates/:candidateId", requireRole("helpdesk", "controller"), async (req, res) => {
    const candidateId = String(req.params.candidateId);
    const { rows } = await pool.query<HelpdeskRow>("select masked_name, masked_phone from candidates where candidate_id = $1", [candidateId]);
    const candidate = rows[0];
    if (candidate === undefined) throw notFound("CANDIDATE_NOT_FOUND", "no such candidate");
    await pool.query("insert into access_log (staff_user, role, candidate_id, at) values ($1, $2, $3, $4)", [
      req.auth?.sub ?? "unknown", req.auth?.role ?? "unknown", candidateId, clock.iso(),
    ]);
    const [stored, results] = await Promise.all([timelineOf(pool, candidateId), resultsForCandidate(deps, candidateId)]);
    // Result lines name the revision and kind only; entries are dropped before they reach the response.
    const lines = results.published ? results.revisions.map((v) => ({ ...v, entry: {}, explanation: null })) : [];
    res.setHeader("Cache-Control", "no-store");
    res.json({
      candidateId, maskedName: candidate.masked_name, maskedPhone: candidate.masked_phone, now: clock.iso(),
      timeline: withResultLines(stored, lines),
    });
  });

  router.get("/departments/me/selections", requireRole("department"), async (req, res) => {
    const departmentId = req.auth?.departmentId;
    if (departmentId === undefined) throw forbidden("token has no department");
    const query = parse(lookupApi.DepartmentSelectionsQuerySchema, req.query);
    const published = publishedRevisions(await deps.revisions.get(), clock.now().getTime());
    const target = query.revision === undefined ? published[published.length - 1] : published.find((r) => r.revisionNo === query.revision);
    // A revision that is not published yet looks exactly like one that does not exist.
    if (target === undefined) throw notFound("REVISION_NOT_FOUND", "no such revision");
    const { rows } = await pool.query<{ candidate_id: string; post_code: string; rank: number }>(
      "select candidate_id, post_code, rank from dept_selections where revision_no = $1 and department_id = $2 order by rank, candidate_id limit $3",
      [target.revisionNo, departmentId, SELECTIONS_LIMIT],
    );
    res.setHeader("Cache-Control", "no-store");
    res.json({ revisionNo: target.revisionNo, items: rows.map((r) => ({ candidateId: r.candidate_id, postCode: r.post_code, rank: r.rank })) });
  });

  router.get("/departments/me/changes", requireRole("department"), async (req, res) => {
    const departmentId = req.auth?.departmentId;
    if (departmentId === undefined) throw forbidden("token has no department");
    const query = parse(lookupApi.DepartmentChangesQuerySchema, req.query);
    const { rows } = await pool.query<{ seq: number; revision_no: number; body: unknown }>(
      "select seq, revision_no, body from dept_changes where department_id = $1 and seq > $2 and publish_at <= $3 order by seq limit $4",
      [departmentId, query.sinceSeq, clock.iso(), CHANGES_LIMIT],
    );
    res.setHeader("Cache-Control", "no-store");
    res.json({ items: rows.map((r) => ({ seq: r.seq, revisionNo: r.revision_no, body: r.body })) });
  });

  return router;
}
