import { formatHundredths } from "./decimal.js";
import { markingHundredths, orderedItems, outcomeMark, questionOutcome, type KeyItem, type Marking } from "./score.js";

export interface KeyVersionData {
  version: number;
  items: readonly KeyItem[];
  marking: Marking;
}

/** Marks of one candidate in one revision (integers in hundredths). */
export interface EntryMarks {
  sheetId: string;
  keyVersion: number;
  normalisationVersion: number | null;
  rawHundredths: number;
  normalisedHundredths: number | null;
  rank: number | null;
}

/** Stored normalisation parameters as 6-place decimal strings. */
export interface NormalisationContext {
  version: number;
  shiftId: string;
  shift: { mean: string; sd: string };
  overall: { mean: string; sd: string };
}

export interface QuestionChange {
  questionNo: number;
  yourAnswer: string;
  before: string;
  after: string;
  delta: string;
}

export interface Explanation {
  previousRevision: number;
  rawBefore: string | null;
  rawAfter: string;
  normalisedBefore: string | null;
  normalisedAfter: string | null;
  questions: QuestionChange[];
  normalisationNote: string | null;
}

/** Differs from the previous revision: another sheet, key version, normalisation version, mark or rank. */
export function isChanged(before: EntryMarks, after: EntryMarks): boolean {
  return (
    before.sheetId !== after.sheetId ||
    before.keyVersion !== after.keyVersion ||
    before.normalisationVersion !== after.normalisationVersion ||
    before.rawHundredths !== after.rawHundredths ||
    before.normalisedHundredths !== after.normalisedHundredths ||
    before.rank !== after.rank
  );
}

function sameItem(a: KeyItem, b: KeyItem): boolean {
  return a.dropped === b.dropped && a.accepted.length === b.accepted.length && a.accepted.every((o, i) => o === b.accepted[i]);
}

/**
 * Every question whose key item changed between the two versions (even when this candidate's mark for it stayed
 * the same), plus any question whose mark changed for another reason (a new marking scheme).
 */
export function questionChanges(answers: string, before: KeyVersionData, after: KeyVersionData): QuestionChange[] {
  const a = orderedItems(before.items);
  const b = orderedItems(after.items);
  const ma = markingHundredths(before.marking);
  const mb = markingHundredths(after.marking);
  const out: QuestionChange[] = [];
  for (let i = 0; i < a.length; i++) {
    const answer = answers[i] as string;
    const x = a[i] as KeyItem;
    const y = b[i] as KeyItem;
    const markBefore = outcomeMark(questionOutcome(answer, x), ma);
    const markAfter = outcomeMark(questionOutcome(answer, y), mb);
    if (sameItem(x, y) && markBefore === markAfter) continue;
    out.push({
      questionNo: i + 1,
      yourAnswer: answer,
      before: formatHundredths(markBefore),
      after: formatHundredths(markAfter),
      delta: formatHundredths(markAfter - markBefore),
    });
  }
  return out;
}

function describeParams(n: NormalisationContext): string {
  return `shift ${n.shiftId} mean ${n.shift.mean}, sd ${n.shift.sd}; overall mean ${n.overall.mean}, sd ${n.overall.sd}`;
}

/** The normalisation parameters before and after, in words, or null when nothing about normalisation changed. */
export function normalisationNote(before: NormalisationContext | null, after: NormalisationContext | null): string | null {
  if (after === null && before === null) return null;
  if (after === null) return "This revision has raw marks only; the earlier normalised mark does not apply.";
  if (before === null) return `Normalised marks are new in this revision (normalisation version ${after.version}): ${describeParams(after)}.`;
  if (before.version === after.version) return null;
  return `Normalisation version ${before.version} to ${after.version}: before ${describeParams(before)}; after ${describeParams(after)}.`;
}

export interface ExplainInput {
  previousRevision: number;
  answers: string;
  before: EntryMarks;
  after: EntryMarks;
  keyBefore: KeyVersionData;
  keyAfter: KeyVersionData;
  normBefore: NormalisationContext | null;
  normAfter: NormalisationContext | null;
}

export interface NewEntrantInput {
  previousRevision: number;
  after: EntryMarks;
  normAfter: NormalisationContext | null;
}

/**
 * A candidate who is in this revision but was not in the previous one (a sheet released after it was built):
 * their first published mark, with null "before" values, so no change is ever unexplained (audit F3).
 */
export function explainNewEntrant(input: NewEntrantInput): Explanation {
  const norm = normalisationNote(null, input.normAfter);
  return {
    previousRevision: input.previousRevision,
    rawBefore: null,
    rawAfter: formatHundredths(input.after.rawHundredths),
    normalisedBefore: null,
    normalisedAfter: input.after.normalisedHundredths === null ? null : formatHundredths(input.after.normalisedHundredths),
    questions: [],
    normalisationNote: `First published mark: this candidate was not in revision ${input.previousRevision}.${norm === null ? "" : ` ${norm}`}`,
  };
}

export function explain(input: ExplainInput): Explanation {
  const fmt = (v: number | null): string | null => (v === null ? null : formatHundredths(v));
  return {
    previousRevision: input.previousRevision,
    rawBefore: formatHundredths(input.before.rawHundredths),
    rawAfter: formatHundredths(input.after.rawHundredths),
    normalisedBefore: fmt(input.before.normalisedHundredths),
    normalisedAfter: fmt(input.after.normalisedHundredths),
    questions: questionChanges(input.answers, input.keyBefore, input.keyAfter),
    normalisationNote: normalisationNote(input.normBefore, input.normAfter),
  };
}
