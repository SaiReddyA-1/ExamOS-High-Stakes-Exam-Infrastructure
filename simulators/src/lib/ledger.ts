/** What a simulator really did, in the order it happened, numbered from 1. The runner reads it to check invariants. */
export interface Ledger<T extends object> {
  add(entry: T): T & { seq: number };
  list(): (T & { seq: number })[];
  reset(): void;
}

export function createLedger<T extends object>(): Ledger<T> {
  let items: (T & { seq: number })[] = [];
  return {
    add(entry) {
      const full = { ...entry, seq: items.length + 1 };
      items.push(full);
      return full;
    },
    list: () => items,
    reset() {
      items = [];
    },
  };
}
