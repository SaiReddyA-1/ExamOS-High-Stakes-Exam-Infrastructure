/** The part of a revision the publish gate needs. */
export interface GateRevision {
  revisionNo: number;
  publishAt: string;
  loaded: boolean;
}

/**
 * Publish gate (B4, INV6): a revision is visible only when its publish minute has passed on the business clock
 * and its snapshot is loaded. Time is passed in, so this is a pure function.
 */
export function isPublished(rev: GateRevision, nowMs: number): boolean {
  return rev.loaded && Date.parse(rev.publishAt) <= nowMs;
}

export function publishedRevisions<T extends GateRevision>(all: readonly T[], nowMs: number): T[] {
  return all.filter((r) => isPublished(r, nowMs)).sort((a, b) => a.revisionNo - b.revisionNo);
}

/** The soonest publish minute still in the future, or null. Announced publish times are public. */
export function nextPublishAt(all: readonly GateRevision[], nowMs: number): string | null {
  let best: string | null = null;
  for (const r of all) {
    if (Date.parse(r.publishAt) > nowMs && (best === null || Date.parse(r.publishAt) < Date.parse(best))) best = r.publishAt;
  }
  return best;
}
