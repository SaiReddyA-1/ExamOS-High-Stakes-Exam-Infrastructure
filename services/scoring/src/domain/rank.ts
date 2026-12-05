export interface RankInput {
  candidateId: string;
  normalisedHundredths: number;
  wrong: number;
  /** YYYY-MM-DD, so string order is date order. */
  dob: string;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The contract's order: normalised descending, wrong answers ascending, date of birth ascending (older first), candidateId ascending. */
export function compareForRank(a: RankInput, b: RankInput): number {
  if (a.normalisedHundredths !== b.normalisedHundredths) return b.normalisedHundredths - a.normalisedHundredths;
  if (a.wrong !== b.wrong) return a.wrong - b.wrong;
  const byDob = cmp(a.dob, b.dob);
  if (byDob !== 0) return byDob;
  return cmp(a.candidateId, b.candidateId);
}

/** Rank 1..n. The candidateId tie-break makes the order total, so no two candidates share a rank. */
export function rankEntries(entries: readonly RankInput[]): Map<string, number> {
  const sorted = [...entries].sort(compareForRank);
  return new Map(sorted.map((e, i) => [e.candidateId, i + 1]));
}
