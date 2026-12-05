// Independent marks oracle. It implements the frozen arithmetic in TASKS.md "Contracts"
// with BigInt and must never import service code: if scoring and this file disagree,
// one of them is wrong, and the runner says so.
import { isqrt, parseScaled, roundDiv } from "./decimal.js";
import type { KeyItem, Marking, ShiftId } from "./types.js";

export interface SheetScore {
  rawHundredths: bigint;
  correct: number;
  wrong: number;
  blank: number;
  dropped: number; // dropped questions; they are not counted as correct
}

export interface Params { meanMicro: bigint; sdMicro: bigint }
export interface ShiftParams extends Params { n: number }

const BLANK = "-";
const MICRO_PER_HUNDREDTH = 10n ** 4n; // scale 10^6 over scale 10^2

function keyByQuestion(answers: string, keyItems: readonly KeyItem[]): Map<number, KeyItem> {
  const byNo = new Map<number, KeyItem>();
  for (const item of keyItems) {
    if (!Number.isInteger(item.questionNo) || item.questionNo < 1 || item.questionNo > answers.length) {
      throw new RangeError(`key item for question ${item.questionNo} is outside 1..${answers.length}`);
    }
    if (byNo.has(item.questionNo)) throw new RangeError(`question ${item.questionNo} appears twice in the key`);
    byNo.set(item.questionNo, item);
  }
  if (byNo.size !== answers.length) throw new RangeError(`key has ${byNo.size} items for ${answers.length} answers`);
  return byNo;
}

// Marks per question: correct (any accepted answer), wrong, blank; a dropped
// question gives everyone the correct mark whatever they answered.
export function scoreSheet(answers: string, keyItems: readonly KeyItem[], marking: Marking): SheetScore {
  const byNo = keyByQuestion(answers, keyItems);
  const mark = { correct: parseScaled(marking.correct, 2), wrong: parseScaled(marking.wrong, 2), blank: parseScaled(marking.blank, 2) };
  const out: SheetScore = { rawHundredths: 0n, correct: 0, wrong: 0, blank: 0, dropped: 0 };
  for (let q = 1; q <= answers.length; q++) {
    const item = byNo.get(q) as KeyItem;
    const answer = answers[q - 1] as string;
    if (item.dropped) { out.dropped++; out.rawHundredths += mark.correct; }
    else if (answer === BLANK) { out.blank++; out.rawHundredths += mark.blank; }
    else if (item.accepted.includes(answer)) { out.correct++; out.rawHundredths += mark.correct; }
    else { out.wrong++; out.rawHundredths += mark.wrong; }
  }
  return out;
}

export function expectedRaw(answers: string, keyItems: readonly KeyItem[], marking: Marking): bigint {
  return scoreSheet(answers, keyItems, marking).rawHundredths;
}

// mean and population standard deviation at scale 10^6 from raw marks in hundredths:
// meanMicro = roundDiv(S1 * 10^4, n); sdMicro = roundDiv(isqrt((n*S2 - S1*S1) * 10^12), n * 100).
export function paramsOf(rawHundredths: readonly bigint[]): ShiftParams {
  const n = rawHundredths.length;
  if (n === 0) throw new RangeError("parameters of an empty population");
  let s1 = 0n;
  let s2 = 0n;
  for (const x of rawHundredths) { s1 += x; s2 += x * x; }
  const N = BigInt(n);
  const meanMicro = roundDiv(s1 * MICRO_PER_HUNDREDTH, N);
  const sdMicro = roundDiv(isqrt((N * s2 - s1 * s1) * 10n ** 12n), N * 100n);
  return { meanMicro, sdMicro, n };
}

export function expectedParams(rawHundredthsByShift: Partial<Record<ShiftId, readonly bigint[]>>): {
  shifts: Partial<Record<ShiftId, ShiftParams>>;
  overall: ShiftParams;
} {
  const shifts: Partial<Record<ShiftId, ShiftParams>> = {};
  const pooled: bigint[] = [];
  for (const [shiftId, raws] of Object.entries(rawHundredthsByShift) as [ShiftId, readonly bigint[]][]) {
    shifts[shiftId] = paramsOf(raws);
    pooled.push(...raws);
  }
  return { shifts, overall: paramsOf(pooled) };
}

// From the STORED parameters (scale 10^6), one division, one rounding half away from zero:
// sd_shift = 0 gives round(overall_mean, 2); otherwise
// roundDiv(M * s + (rawMicro - m) * SD, s * 10^4).
export function expectedNormalised(rawHundredths: bigint, shiftParams: Params, overallParams: Params): bigint {
  const { meanMicro: m, sdMicro: s } = shiftParams;
  const { meanMicro: M, sdMicro: SD } = overallParams;
  if (s === 0n) return roundDiv(M, MICRO_PER_HUNDREDTH);
  const rawMicro = rawHundredths * MICRO_PER_HUNDREDTH;
  return roundDiv(M * s + (rawMicro - m) * SD, s * MICRO_PER_HUNDREDTH);
}

// The runner accepts a stored 6-place parameter within 1 unit of the oracle's value.
export function withinOneMicro(expectedMicro: bigint, stored: string): boolean {
  const diff = parseScaled(stored, 6) - expectedMicro;
  return diff >= -1n && diff <= 1n;
}
