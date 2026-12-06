import type pg from "pg";
import { clock, redis } from "@ph/platform";
import type { LookupSettings } from "../config.js";
import { dobHash, sameHash } from "../domain/dob.js";
import { nextPublishAt, publishedRevisions } from "../domain/gate.js";
import { failKey, localFailures } from "./limiter.js";
import { withinMs } from "./redis-safe.js";
import type { RevisionMeta } from "./revisions.js";

export interface ResultBody {
  entry: Record<string, unknown>;
  explanation: unknown;
}

export interface RevisionView {
  revisionNo: number;
  kind: RevisionMeta["kind"];
  reason: string;
  publishAt: string;
  entry: Record<string, unknown>;
  explanation: unknown;
}

export interface ReadDeps {
  pool: pg.Pool;
  settings: LookupSettings;
  revisions: { get(): Promise<RevisionMeta[]> };
}

const NONE = "-";
export const resKey = (revisionNo: number, candidateId: string): string => `res:${revisionNo}:${candidateId}`;
export const candKey = (candidateId: string): string => `cand:${candidateId}`;
/** A candidate that does not exist is remembered only briefly, so a new application is found within seconds. */
const NEGATIVE_CAND_TTL_SECONDS = 5;

interface EntryRow {
  revision_no: number;
  body: ResultBody;
}

async function mget(deps: ReadDeps, keys: string[]): Promise<(string | null)[]> {
  if (keys.length === 0) return [];
  const got = await withinMs(deps.settings.LOOKUP_REDIS_TIMEOUT_MS, () => redis.mget(keys));
  return got ?? keys.map(() => null);
}

/** Result bodies for the given published revisions: one Redis round trip, PostgreSQL for whatever is missing. */
async function entriesFor(
  deps: ReadDeps,
  candidateId: string,
  published: RevisionMeta[],
  cached: (string | null)[],
): Promise<Map<number, ResultBody>> {
  const found = new Map<number, ResultBody>();
  const missing: number[] = [];
  published.forEach((rev, i) => {
    const raw = cached[i] ?? null;
    if (raw === null) missing.push(rev.revisionNo);
    else if (raw !== NONE) found.set(rev.revisionNo, JSON.parse(raw) as ResultBody);
  });
  if (missing.length === 0) return found;
  const { rows } = await deps.pool.query<EntryRow>(
    "select revision_no, body from result_entries where candidate_id = $1 and revision_no = any($2::int[])",
    [candidateId, missing],
  );
  const byRev = new Map(rows.map((r) => [r.revision_no, r.body]));
  const ttl = deps.settings.LOOKUP_CACHE_TTL_SECONDS;
  const writes: Promise<unknown>[] = [];
  for (const revisionNo of missing) {
    const body = byRev.get(revisionNo);
    if (body) found.set(revisionNo, body);
    // Only revisions that passed the gate are ever read here, so nothing about an unpublished revision is cached.
    writes.push(withinMs(deps.settings.LOOKUP_REDIS_TIMEOUT_MS, () => redis.set(resKey(revisionNo, candidateId), body ? JSON.stringify(body) : NONE, "EX", ttl)));
  }
  await Promise.all(writes);
  return found;
}

export function viewsOf(published: RevisionMeta[], bodies: Map<number, ResultBody>): RevisionView[] {
  const out: RevisionView[] = [];
  for (const rev of published) {
    const body = bodies.get(rev.revisionNo);
    if (body) out.push({ revisionNo: rev.revisionNo, kind: rev.kind, reason: rev.reason, publishAt: rev.publishAt, entry: body.entry, explanation: body.explanation });
  }
  return out;
}

export type Sealed = { published: false; publishAt: string | null; now: string };
export type Visible = { published: true; now: string; current: RevisionView; revisions: RevisionView[] };

function shape(now: string, views: RevisionView[], all: RevisionMeta[], nowMs: number, publishedAny: boolean): Sealed | Visible {
  const current = views[views.length - 1];
  if (current === undefined) return { published: false, publishAt: publishedAny ? null : nextPublishAt(all, nowMs), now };
  return { published: true, now, current, revisions: views };
}

/** A signed-in candidate reading their own results. */
export async function resultsForCandidate(deps: ReadDeps, candidateId: string): Promise<Sealed | Visible> {
  const nowMs = clock.now().getTime();
  const all = await deps.revisions.get();
  const published = publishedRevisions(all, nowMs);
  const cached = await mget(deps, published.map((r) => resKey(r.revisionNo, candidateId)));
  const bodies = await entriesFor(deps, candidateId, published, cached);
  return shape(clock.iso(), viewsOf(published, bodies), all, nowMs, published.length > 0);
}

export type PairOutcome =
  | { kind: "blocked" }
  | { kind: "wrong" }
  | { kind: "ok"; body: Sealed | Visible; hadFailures: boolean };

/**
 * The public lookup. One Redis round trip reads the failed-attempt counter, the candidate's hash and every published
 * revision's cached entry; PostgreSQL answers whatever Redis did not.
 */
export async function lookupPair(deps: ReadDeps, candidateId: string, dob: string): Promise<PairOutcome> {
  const nowMs = clock.now().getTime();
  const all = await deps.revisions.get();
  const published = publishedRevisions(all, nowMs);
  const got = await mget(deps, [failKey(candidateId), candKey(candidateId), ...published.map((r) => resKey(r.revisionNo, candidateId))]);
  const failures = Number(got[0] ?? 0) + localFailures(candidateId);
  if (failures >= deps.settings.LOOKUP_FAIL_LIMIT) return { kind: "blocked" };

  let stored = got[1] ?? null;
  if (stored === null) stored = await candidateHash(deps, candidateId);
  // Always hash, so an unknown id costs the same as a wrong date.
  const given = dobHash(deps.settings.LOOKUP_PEPPER, candidateId, dob);
  if (stored === NONE || !sameHash(stored, given)) return { kind: "wrong" };

  const bodies = await entriesFor(deps, candidateId, published, got.slice(2));
  const body = shape(clock.iso(), viewsOf(published, bodies), all, nowMs, published.length > 0);
  return { kind: "ok", body, hadFailures: failures > 0 };
}

async function candidateHash(deps: ReadDeps, candidateId: string): Promise<string> {
  const { rows } = await deps.pool.query<{ dob_hash: string }>("select dob_hash from candidates where candidate_id = $1", [candidateId]);
  const hash = rows[0]?.dob_hash ?? NONE;
  const ttl = hash === NONE ? NEGATIVE_CAND_TTL_SECONDS : deps.settings.LOOKUP_CACHE_TTL_SECONDS;
  await withinMs(deps.settings.LOOKUP_REDIS_TIMEOUT_MS, () => redis.set(candKey(candidateId), hash, "EX", ttl));
  return hash;
}
