// What a full run must change: compare the current active seats with the new result.
import type { AssignmentOut, ShiftId } from "./types.js";

export interface ActiveSeat {
  candidateId: string;
  centreId: string;
  shiftId: ShiftId;
  seatNo: number;
}

export interface ResultDiff {
  /** candidates whose active seat stays exactly as it is */
  kept: number;
  /** candidates whose active seat ends (moved, or now unplaced) */
  supersede: string[];
  /** new active rows (first seat, or a moved seat) */
  insert: AssignmentOut[];
}

const sameSeat = (a: ActiveSeat, b: AssignmentOut): boolean =>
  a.centreId === b.centreId && a.shiftId === b.shiftId && a.seatNo === b.seatNo;

/** A rerun on identical input gives kept = all, supersede = [], insert = []: it writes nothing. */
export function diffResult(current: readonly ActiveSeat[], next: readonly AssignmentOut[]): ResultDiff {
  const nextById = new Map(next.map((a) => [a.candidateId, a]));
  const currentById = new Map(current.map((a) => [a.candidateId, a]));
  let kept = 0;
  const supersede: string[] = [];
  for (const cur of current) {
    const n = nextById.get(cur.candidateId);
    if (n && sameSeat(cur, n)) kept += 1;
    else supersede.push(cur.candidateId);
  }
  const insert = next.filter((n) => {
    const cur = currentById.get(n.candidateId);
    return !cur || !sameSeat(cur, n);
  });
  return { kept, supersede, insert };
}
