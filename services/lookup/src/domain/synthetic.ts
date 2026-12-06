/** Candidate n is `C` plus seven digits. */
export const candidateIdOf = (n: number): string => `C${String(n).padStart(7, "0")}`;

const DAY_MS = 86_400_000;
const EPOCH_MS = Date.UTC(1990, 0, 1);

/** The contract: the date of birth of candidate n is 1990-01-01 plus (n mod 9000) days. */
export function syntheticDob(n: number): string {
  return new Date(EPOCH_MS + (n % 9000) * DAY_MS).toISOString().slice(0, 10);
}

/** Small deterministic generator (mulberry32), so a seed gives the same marks every time. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SyntheticBody {
  entry: {
    shiftId: "S1" | "S2" | "S3";
    keyVersion: number;
    normalisationVersion: number | null;
    raw: string;
    normalised: string | null;
    correct: number;
    wrong: number;
    blank: number;
    dropped: number;
    rank: number | null;
    selectedPost: string | null;
  };
  explanation: null;
}

const hundredths = (v: number): string => `${v < 0 ? "-" : ""}${Math.floor(Math.abs(v) / 100)}.${String(Math.abs(v) % 100).padStart(2, "0")}`;

/** One synthetic result. Marks are integer hundredths, written as two decimal places. */
export function syntheticBody(n: number, seed: number, count: number): SyntheticBody {
  const next = rng((seed * 2654435761 + n) >>> 0);
  const correct = Math.floor(next() * 120);
  const wrong = Math.floor(next() * (150 - correct) * 0.5);
  const blank = 150 - correct - wrong;
  const raw = correct * 100 - wrong * 25;
  return {
    entry: {
      shiftId: (["S1", "S2", "S3"] as const)[n % 3] ?? "S1",
      keyVersion: 1,
      normalisationVersion: 1,
      raw: hundredths(raw),
      normalised: hundredths(raw + 100),
      correct,
      wrong,
      blank,
      dropped: 0,
      rank: n <= count ? n : null,
      selectedPost: n % 10 === 0 ? `P${String((n / 10) % 8 + 1).padStart(2, "0")}` : null,
    },
    explanation: null,
  };
}
