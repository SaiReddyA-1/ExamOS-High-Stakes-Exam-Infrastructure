import { RuleError } from "./errors.js";
import { OPTIONS, orderedItems, type KeyItem, type Marking } from "./score.js";

export interface KeyChange {
  questionNo: number;
  before: { accepted: string[]; dropped: boolean };
  after: { accepted: string[]; dropped: boolean };
}

export interface RequestedChange {
  questionNo: number;
  accepted?: string[] | undefined;
  dropped?: boolean | undefined;
}

const VALID = new Set<string>(OPTIONS);

/** Sorted, de-duplicated options; each must be A, B, C or D. */
function normaliseAccepted(accepted: readonly string[], questionNo: number): string[] {
  const out = [...new Set(accepted)].sort();
  for (const option of out) {
    if (!VALID.has(option)) throw new RuleError("BAD_KEY", `question ${questionNo}: option ${JSON.stringify(option)} is not A, B, C or D`);
  }
  return out;
}

/** The first key of a shift: one item per question 1..150, each with at least one accepted option. */
export function provisionalItems(items: readonly { questionNo: number; accepted: string[] }[]): KeyItem[] {
  const ordered = orderedItems(items.map((i) => ({ questionNo: i.questionNo, accepted: i.accepted, dropped: false })));
  return ordered.map((item) => {
    const accepted = normaliseAccepted(item.accepted, item.questionNo);
    if (accepted.length === 0) throw new RuleError("BAD_KEY", `question ${item.questionNo} has no accepted option`);
    return { questionNo: item.questionNo, accepted, dropped: false };
  });
}

/**
 * The next version's items: the previous items with the requested changes applied. A dropped question keeps its
 * accepted options (they no longer count); `dropped: false` restores it. A question named twice is refused.
 */
export function applyChanges(previous: readonly KeyItem[], changes: readonly RequestedChange[]): KeyItem[] {
  const next = orderedItems(previous).map((item) => ({ ...item, accepted: [...item.accepted] }));
  const seen = new Set<number>();
  for (const change of changes) {
    const q = change.questionNo;
    if (seen.has(q)) throw new RuleError("BAD_KEY", `question ${q} is changed twice`);
    seen.add(q);
    const item = next[q - 1];
    if (!item) throw new RuleError("BAD_KEY", `question ${q} is outside 1..150`);
    if (change.accepted !== undefined) item.accepted = normaliseAccepted(change.accepted, q);
    if (change.dropped !== undefined) item.dropped = change.dropped;
    if (!item.dropped && item.accepted.length === 0) throw new RuleError("BAD_KEY", `question ${q} has no accepted option`);
  }
  return next;
}

function sameState(a: KeyItem, b: KeyItem): boolean {
  return a.dropped === b.dropped && a.accepted.length === b.accepted.length && a.accepted.every((o, i) => o === b.accepted[i]);
}

/** Questions whose item differs between two versions, in question order (what key.published and the explanation report). */
export function diffKeys(before: readonly KeyItem[], after: readonly KeyItem[]): KeyChange[] {
  const a = orderedItems(before);
  const b = orderedItems(after);
  const out: KeyChange[] = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as KeyItem;
    const y = b[i] as KeyItem;
    if (!sameState(x, y)) {
      out.push({
        questionNo: x.questionNo,
        before: { accepted: [...x.accepted], dropped: x.dropped },
        after: { accepted: [...y.accepted], dropped: y.dropped },
      });
    }
  }
  return out;
}

export function sameMarking(a: Marking, b: Marking): boolean {
  return a.correct === b.correct && a.wrong === b.wrong && a.blank === b.blank;
}

/** A repeated PUT of the first key is harmless only when it says exactly the same thing. */
export function sameKey(a: { items: readonly KeyItem[]; marking: Marking }, b: { items: readonly KeyItem[]; marking: Marking }): boolean {
  return sameMarking(a.marking, b.marking) && diffKeys(a.items, b.items).length === 0;
}
