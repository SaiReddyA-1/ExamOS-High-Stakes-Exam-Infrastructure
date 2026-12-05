// Seeded synthetic applicants for POST /control/bulk-applicants. Names come from two short lists; phones stay in the 90000 00000 test range.
const GIVEN = ["Aarav", "Bhavana", "Chaitanya", "Deepika", "Eshwar", "Farida", "Gopal", "Harini", "Imran", "Jyothi",
  "Kiran", "Lavanya", "Mohan", "Neha", "Omkar", "Padma", "Rahul", "Sravani", "Tarun", "Uma", "Varun", "Yamini"];
const FAMILY = ["Reddy", "Naidu", "Rao", "Sharma", "Khan", "Varma", "Chowdary", "Pillai", "Das", "Iyer", "Gupta", "Shaik"];

export interface SyntheticApplicant {
  name: string;
  dob: string;
  phone: string;
  whatsappOptIn: boolean;
  districtPrefs: [string, string, string];
  needGround: boolean;
  needScribe: boolean;
  postPrefs: string[];
}

export interface SyntheticOptions {
  groundPercent: number;
  scribePercent: number;
  districts: string[];
  posts: string[];
}

/** mulberry32: a small seeded generator, so the same seed gives the same applicants. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(rng: () => number, items: readonly T[]): T => items[Math.floor(rng() * items.length)] as T;
const between = (rng: () => number, min: number, max: number): number => min + Math.floor(rng() * (max - min + 1));

function shuffled<T>(rng: () => number, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const two = (n: number): string => String(n).padStart(2, "0");

export function makeSyntheticApplicant(rng: () => number, index: number, opts: SyntheticOptions): SyntheticApplicant {
  const districts = shuffled(rng, opts.districts);
  // With fewer than 3 districts the preferences repeat, which the schema allows.
  const prefs: [string, string, string] = [districts[0] ?? "", districts[1] ?? districts[0] ?? "", districts[2] ?? districts[0] ?? ""];
  return {
    name: `${pick(rng, GIVEN)} ${pick(rng, FAMILY)}`,
    dob: `${between(rng, 1980, 2004)}-${two(between(rng, 1, 12))}-${two(between(rng, 1, 28))}`,
    phone: `90000${String(index % 100000).padStart(5, "0")}`,
    whatsappOptIn: rng() < 0.7,
    districtPrefs: prefs,
    needGround: rng() * 100 < opts.groundPercent,
    needScribe: rng() * 100 < opts.scribePercent,
    postPrefs: shuffled(rng, opts.posts).slice(0, between(rng, 1, Math.min(3, opts.posts.length))),
  };
}
