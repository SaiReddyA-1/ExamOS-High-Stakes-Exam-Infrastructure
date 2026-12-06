/** Candidate n is `C` plus seven digits. */
export const candidateIdOf = (n: number): string => `C${String(n).padStart(7, "0")}`;

// Days from 1970-01-01 to 1990-01-01.
const DAYS_TO_1990 = 7305;

/** Calendar date of a day number counted from 1970-01-01 (proleptic Gregorian, no Date object involved). */
function civilFromDays(days: number): string {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The contract: the date of birth of candidate n is 1990-01-01 plus (n mod 9000) days. */
export function syntheticDob(n: number): string {
  return civilFromDays(DAYS_TO_1990 + (n % 9000));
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
