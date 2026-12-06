import type pg from "pg";
import { clock } from "@ph/platform";
import type { GateRevision } from "../domain/gate.js";

export interface RevisionMeta extends GateRevision {
  kind: "provisional" | "final" | "correction";
  reason: string;
}

interface Row {
  revision_no: number;
  kind: RevisionMeta["kind"];
  reason: string;
  publish_at: Date;
  loaded: boolean;
}

/**
 * Every approved revision, kept in memory for `ttlMs` of real time. Whether one is visible is decided on each
 * request from the business clock, so the cache only delays a newly approved revision, never shows one early.
 */
export function createRevisionsCache(pool: pg.Pool, ttlMs: number): { get(): Promise<RevisionMeta[]>; invalidate(): void } {
  let value: RevisionMeta[] = [];
  let at = Number.NEGATIVE_INFINITY;
  let inflight: Promise<RevisionMeta[]> | undefined;
  const fetchAll = async (): Promise<RevisionMeta[]> => {
    const { rows } = await pool.query<Row>("select revision_no, kind, reason, publish_at, loaded from revisions order by revision_no");
    value = rows.map((r) => ({ revisionNo: r.revision_no, kind: r.kind, reason: r.reason, publishAt: r.publish_at.toISOString(), loaded: r.loaded }));
    at = clock.realNow();
    return value;
  };
  return {
    async get() {
      if (clock.realNow() - at < ttlMs) return value;
      inflight ??= fetchAll().finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
    invalidate() {
      at = Number.NEGATIVE_INFINITY;
    },
  };
}
