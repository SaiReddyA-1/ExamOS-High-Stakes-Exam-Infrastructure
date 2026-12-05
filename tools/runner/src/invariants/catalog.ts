import type { InvariantDef } from "./types.js";

// Names, the outside sources each invariant needs before PASS (TASKS.md "Contracts"
// evidence table), and the services whose self-checks are collected for it.
export const INVARIANTS: readonly InvariantDef[] = [
  { id: "INV1", name: "Fee charged once, upheld objection refunded once", outside: ["simulator-ledger"], services: ["payments"] },
  { id: "INV2", name: "No centre and shift over capacity", outside: ["public-api", "runner-oracle"], services: ["allocation"] },
  { id: "INV3", name: "One seat per candidate, rerun identical", outside: ["runner-oracle"], services: ["allocation"] },
  { id: "INV4", name: "No sheet lost or scored twice", outside: ["simulator-ledger", "public-api"], services: ["scanning", "scoring"] },
  { id: "INV5", name: "Every mark traces to image, key and normalisation", outside: ["runner-oracle"], services: ["scoring"] },
  { id: "INV6", name: "Published only when fully scored, never early", outside: ["public-api", "runner-oracle"], services: ["scoring", "lookup"] },
  { id: "INV7", name: "No silent change, numbered revisions with reason", outside: ["public-api", "runner-oracle"], services: ["scoring", "lookup"] },
  { id: "INV8", name: "Replaced card or selection invalid everywhere", outside: ["public-api"], services: ["admitcard", "lookup"] },
  { id: "INV9", name: "Everyone notified, never twice on a channel", outside: ["simulator-ledger"], services: ["notifications"] },
  { id: "INV10", name: "Nobody sees another candidate's data", outside: ["public-api"],
    services: ["registration", "payments", "allocation", "admitcard", "scanning", "scoring", "lookup", "notifications"] },
];

export function defOf(id: InvariantDef["id"]): InvariantDef {
  const d = INVARIANTS.find((x) => x.id === id);
  if (!d) throw new Error(`unknown invariant ${id}`);
  return d;
}
