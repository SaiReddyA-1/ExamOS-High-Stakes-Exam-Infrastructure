import { parseHundredths } from "./decimal.js";
import { RuleError } from "./errors.js";

export const QUESTIONS = 150;
export const OPTIONS = ["A", "B", "C", "D"] as const;
export const BLANK = "-";

export interface KeyItem {
  questionNo: number;
  accepted: string[];
  dropped: boolean;
}

/** Decimal strings with at most 2 places, stored on the key version (for example "1", "-0.25", "0"). */
export interface Marking {
  correct: string;
  wrong: string;
  blank: string;
}

export interface SheetScore {
  rawHundredths: number;
  correct: number;
  wrong: number;
  blank: number;
  /** Dropped questions give the correct mark to everyone and are counted here, not in `correct`. */
  dropped: number;
}

export type QuestionOutcome = "correct" | "wrong" | "blank" | "dropped";

interface MarkingHundredths {
  correct: number;
  wrong: number;
  blank: number;
}

export function markingHundredths(marking: Marking): MarkingHundredths {
  return { correct: parseHundredths(marking.correct), wrong: parseHundredths(marking.wrong), blank: parseHundredths(marking.blank) };
}

/** One question: a dropped question counts as correct whatever was marked (blank included); any accepted option is correct. */
export function questionOutcome(answer: string, item: KeyItem): QuestionOutcome {
  if (item.dropped) return "dropped";
  if (answer === BLANK) return "blank";
  return item.accepted.includes(answer) ? "correct" : "wrong";
}

export function outcomeMark(outcome: QuestionOutcome, m: MarkingHundredths): number {
  return outcome === "wrong" ? m.wrong : outcome === "blank" ? m.blank : m.correct;
}

/** Items in question order, exactly one per question 1..150. Throws RuleError otherwise. */
export function orderedItems(items: readonly KeyItem[]): KeyItem[] {
  const byNo: (KeyItem | undefined)[] = new Array<KeyItem | undefined>(QUESTIONS);
  for (const item of items) {
    const q = item.questionNo;
    if (!Number.isInteger(q) || q < 1 || q > QUESTIONS) throw new RuleError("BAD_KEY", `question ${q} is outside 1..${QUESTIONS}`);
    if (byNo[q - 1]) throw new RuleError("BAD_KEY", `question ${q} appears twice`);
    byNo[q - 1] = item;
  }
  const missing = byNo.findIndex((item) => item === undefined);
  if (missing >= 0) throw new RuleError("BAD_KEY", `question ${missing + 1} has no key item`);
  return byNo as KeyItem[];
}

/** The pure scoring function: answers (150 characters of A to D or "-") against the key items and marking. */
export function score(answers: string, items: readonly KeyItem[], marking: Marking): SheetScore {
  if (answers.length !== QUESTIONS) throw new RuleError("BAD_ANSWERS", `answers must have ${QUESTIONS} characters`);
  const ordered = orderedItems(items);
  const m = markingHundredths(marking);
  const out: SheetScore = { rawHundredths: 0, correct: 0, wrong: 0, blank: 0, dropped: 0 };
  for (let i = 0; i < QUESTIONS; i++) {
    const outcome = questionOutcome(answers[i] as string, ordered[i] as KeyItem);
    out[outcome] += 1;
    out.rawHundredths += outcomeMark(outcome, m);
  }
  return out;
}
