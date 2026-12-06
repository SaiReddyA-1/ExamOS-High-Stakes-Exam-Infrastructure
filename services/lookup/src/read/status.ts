import type pg from "pg";
import { clock } from "@ph/platform";
import type { RevisionMeta } from "./revisions.js";
import type { RevisionView } from "./results.js";

export interface TimelineItem {
  eventId: string;
  occurredAt: string;
  type: string;
  summary: Record<string, unknown>;
  traceId: string;
}

interface TimelineRow {
  event_id: string;
  occurred_at: Date;
  type: string;
  summary: Record<string, unknown>;
  trace_id: string;
}

const TIMELINE_LIMIT = 500;

export async function timelineOf(pool: pg.Pool, candidateId: string): Promise<TimelineItem[]> {
  const { rows } = await pool.query<TimelineRow>(
    "select event_id, occurred_at, type, summary, trace_id from timeline where candidate_id = $1 order by occurred_at, event_id limit $2",
    [candidateId, TIMELINE_LIMIT],
  );
  return rows.map((r) => ({ eventId: r.event_id, occurredAt: r.occurred_at.toISOString(), type: r.type, summary: r.summary, traceId: r.trace_id }));
}

/**
 * Result lines are added here, at read time, only for revisions that passed the publish gate and that hold an
 * entry for this candidate. They name the revision and its kind, never marks (B4).
 */
export function withResultLines(stored: TimelineItem[], views: RevisionView[]): TimelineItem[] {
  const lines: TimelineItem[] = views.map((v) => ({
    eventId: `result-${v.revisionNo}`,
    occurredAt: v.publishAt,
    type: "result.revision.approved",
    summary: { revisionNo: v.revisionNo, kind: v.kind, reason: v.reason },
    traceId: "",
  }));
  return [...stored, ...lines].sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
}

export type CardState =
  | { state: "none" }
  | { state: "queued" | "generating"; generated: number; total: number | null; progress: string | null }
  | { state: "ready"; version: number; issuedAt: string | null };

interface Progress {
  generated: number;
  total: number | null;
}

const PROGRESS_TTL_MS = 2_000;

/** How many candidates have a card, against the size of the latest run. Reused for 2 s: it is a count over every card. */
export function createProgress(pool: pg.Pool): () => Promise<Progress> {
  let value: Progress = { generated: 0, total: null };
  let at = Number.NEGATIVE_INFINITY;
  let inflight: Promise<Progress> | undefined;
  const fetchOnce = async (): Promise<Progress> => {
    const [g, t] = await Promise.all([
      pool.query<{ n: number }>("select count(distinct candidate_id)::int as n from cards where qr_token is not null"),
      pool.query<{ total: number }>("select total from card_runs order by started_at desc, run_id limit 1"),
    ]);
    value = { generated: g.rows[0]?.n ?? 0, total: t.rows[0]?.total ?? null };
    at = clock.realNow();
    return value;
  };
  return async () => {
    if (clock.realNow() - at < PROGRESS_TTL_MS) return value;
    inflight ??= fetchOnce().finally(() => {
      inflight = undefined;
    });
    return inflight;
  };
}

interface CardRow {
  version: number;
  issued_at: Date | null;
}

export async function cardStateOf(
  pool: pg.Pool,
  progress: () => Promise<Progress>,
  candidateId: string,
  hasSeat: boolean,
): Promise<CardState> {
  const { rows } = await pool.query<CardRow>(
    "select version, issued_at from cards where candidate_id = $1 and status = 'valid' and qr_token is not null order by version desc limit 1",
    [candidateId],
  );
  const card = rows[0];
  if (card) return { state: "ready", version: card.version, issuedAt: card.issued_at?.toISOString() ?? null };
  if (!hasSeat) return { state: "none" };
  const p = await progress();
  const generating = p.total !== null && p.generated < p.total;
  return {
    state: generating ? "generating" : "queued",
    generated: p.generated,
    total: p.total,
    progress: p.total === null ? null : `${p.generated} of ${p.total} generated`,
  };
}

export type { RevisionMeta };
