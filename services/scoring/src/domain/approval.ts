export interface ApprovalBlocker {
  gate: string;
  detail: string;
}

/** What approval needs to know about the revision, the history and the keys at the moment it decides. */
export interface ApprovalFacts {
  revisionNo: number;
  /** the approved revision this draft was diffed against when it was built */
  baseRevision: number | null;
  keyVersions: Readonly<Record<string, number>>;
  /** newest approved revision now */
  lastApproved: number | null;
  /** latest key version of every shift that has a key */
  latestKeys: Readonly<Record<string, number>>;
  /** drafts numbered between the last approved revision and this one that are still built on the latest keys */
  liveEarlier: readonly number[];
}

/**
 * Approval rules (audit F1): a revision is approved only when it is the next live number after the last approved
 * one, was diffed against that same approved revision, and is built on the latest key of every shift. Anything else
 * would publish a history with a silent change or with a stale key. Returns every reason, empty when approvable.
 */
export function approvalBlockers(f: ApprovalFacts): ApprovalBlocker[] {
  const out: ApprovalBlocker[] = [];
  if (f.lastApproved !== null && f.revisionNo < f.lastApproved) {
    out.push({ gate: "order", detail: `revision ${f.lastApproved} is already approved, so revision ${f.revisionNo} can no longer be` });
  }
  for (const n of f.liveEarlier) out.push({ gate: "order", detail: `revision ${n} comes first and is still waiting for a decision` });
  if (f.baseRevision !== f.lastApproved) {
    const was = f.baseRevision === null ? "no approved revision" : `revision ${f.baseRevision}`;
    const now = f.lastApproved === null ? "no approved revision" : `revision ${f.lastApproved}`;
    out.push({ gate: "base", detail: `built against ${was}, but the latest approved is ${now}; rebuild it so its explanations match` });
  }
  for (const [shift, latest] of Object.entries(f.latestKeys).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const used = f.keyVersions[shift];
    if (used !== latest) out.push({ gate: "key", detail: `${shift}: built on key v${used ?? "none"}, the latest is v${latest}` });
  }
  return out;
}
