// Seeded data generators. Names are generated from two short lists (no real people);
// phones stay in the 90000 00000 to 90000 99999 test range.
import { chance, mulberry32, pick, randInt, seedFrom, shuffle, uuidFrom } from "./prng.js";
import { SHIFT_IDS } from "./types.js";
import type { CentreInput, KeyItem, Marking, Rng, SeatCapacity, ShiftId } from "./types.js";

const GIVEN = ["Aarav", "Bhavana", "Chaitanya", "Deepika", "Eshwar", "Farida", "Gopal", "Harini", "Imran", "Jyothi",
  "Kiran", "Lavanya", "Mohan", "Neha", "Omkar", "Padma", "Rahul", "Sravani", "Tarun", "Uma", "Varun", "Yamini"];
const FAMILY = ["Reddy", "Naidu", "Rao", "Sharma", "Khan", "Varma", "Chowdary", "Pillai", "Das", "Iyer", "Gupta", "Shaik"];

export const DEFAULT_DISTRICTS: readonly string[] = Array.from({ length: 30 }, (_, i) => `District ${String(i + 1).padStart(2, "0")}`);
export const DEFAULT_POSTS: readonly string[] = Array.from({ length: 8 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`);
export const OPTIONS = ["A", "B", "C", "D"] as const;
export const QUESTIONS = 150;
export const DEFAULT_MARKING: Marking = { correct: "1", wrong: "-0.25", blank: "0" };

export interface Applicant {
  name: string;
  dob: string; // YYYY-MM-DD
  phone: string;
  whatsappOptIn: boolean;
  districtPrefs: [string, string, string];
  needs: { groundFloor: boolean; scribe: boolean };
  postPrefs: string[];
  feeCategory: "general" | "waived";
}

export interface ApplicantOptions {
  districts?: readonly string[];
  posts?: readonly string[];
  groundPercent?: number;
  scribePercent?: number;
  waivedPercent?: number;
}

function dobFrom(rng: Rng): string {
  const y = randInt(rng, 1980, 2004);
  const m = randInt(rng, 1, 12);
  const d = randInt(rng, 1, 28);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Applicant number i gets phone 90000 + i (mod 100000), so phones are unique per run up to 100,000.
export function makeApplicant(rng: Rng, i: number, opts: ApplicantOptions = {}): Applicant {
  const districts = opts.districts ?? DEFAULT_DISTRICTS;
  if (districts.length < 3) throw new RangeError("need at least 3 districts");
  const prefs = shuffle(rng, districts).slice(0, 3) as [string, string, string];
  const posts = shuffle(rng, opts.posts ?? DEFAULT_POSTS).slice(0, randInt(rng, 1, 3));
  return {
    name: `${pick(rng, GIVEN)} ${pick(rng, FAMILY)}`,
    dob: dobFrom(rng),
    phone: `90000${String(i % 100000).padStart(5, "0")}`,
    whatsappOptIn: chance(rng, 70),
    districtPrefs: prefs,
    needs: { groundFloor: chance(rng, opts.groundPercent ?? 5), scribe: chance(rng, opts.scribePercent ?? 1) },
    postPrefs: posts,
    feeCategory: chance(rng, opts.waivedPercent ?? 10) ? "waived" : "general",
  };
}

export interface CentreSpec {
  count: number;
  districts?: readonly string[];
  seatsMin?: number;
  seatsMax?: number;
  groundPercent?: number;
  scribePercent?: number;
}

function capacityFor(rng: Rng, spec: CentreSpec): SeatCapacity {
  const seats = randInt(rng, spec.seatsMin ?? 200, spec.seatsMax ?? 1200);
  const ground = Math.round((seats * (spec.groundPercent ?? 10)) / 100);
  const scribe = Math.round((seats * (spec.scribePercent ?? 2)) / 100);
  return { general: seats - ground - scribe, ground, scribe };
}

// The same physical seats serve every shift, so each shift gets the same capacity.
export function makeCentres(rng: Rng, spec: CentreSpec): CentreInput[] {
  const districts = spec.districts ?? DEFAULT_DISTRICTS;
  return Array.from({ length: spec.count }, (_, i) => {
    const district = districts[i % districts.length] as string;
    const cap = capacityFor(rng, spec);
    const shifts = Object.fromEntries(SHIFT_IDS.map((s) => [s, { ...cap }])) as Record<ShiftId, SeatCapacity>;
    const no = String(i + 1).padStart(3, "0");
    return { centreId: uuidFrom(rng), name: `Centre ${no}, ${district}`, address: `${i + 1} College Road, ${district}`, district, shifts };
  });
}

// One accepted option per question, decided by (seed, shiftId) only.
export function makeKey(seed: number, shiftId: ShiftId): { items: KeyItem[]; marking: Marking } {
  const rng = mulberry32(seedFrom(seed, "key", shiftId));
  const items = Array.from({ length: QUESTIONS }, (_, i) => ({ questionNo: i + 1, accepted: [pick(rng, OPTIONS)] }));
  return { items, marking: { ...DEFAULT_MARKING } };
}

// 150 characters of A, B, C, D or "-". Each candidate gets an ability and a blank
// rate from (seed, candidateId, shiftId), so marks spread like a real exam and repeat per seed.
export function makeAnswers(seed: number, candidateId: string, shiftId: ShiftId): string {
  const key = makeKey(seed, shiftId).items;
  const rng = mulberry32(seedFrom(seed, "answers", candidateId, shiftId));
  const ability = 0.25 + 0.65 * rng();
  const blankRate = 0.02 + 0.18 * rng();
  let out = "";
  for (const item of key) {
    const right = item.accepted[0] as string;
    const r = rng();
    if (r < blankRate) out += "-";
    else if (rng() < ability) out += right;
    else out += pick(rng, OPTIONS.filter((o) => o !== right));
  }
  return out;
}
