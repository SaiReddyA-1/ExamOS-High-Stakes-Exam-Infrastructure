// INV8: a replaced or withdrawn admit card shows as invalid everywhere, including its QR
// code. From outside: the cards export has at most one valid card per candidate and no
// (candidate, version) twice; every card's PDF really exists in the object store (the
// runner's own S3 client); every candidate the scenario expects to hold a card holds exactly
// one valid card; every old QR token the runner kept verifies as invalid on the public route.
import { admitcardApi, lookupApi } from "@ph/contracts";
import { z } from "zod";
import type { Evidence } from "../contract-shapes.js";
import { errorText, evidence } from "./types.js";
import type { CheckEnv, CheckOutput } from "./types.js";

export type CardRow = z.infer<typeof admitcardApi.CardExportItemSchema>;
export const CARD_BUCKET = "admit-cards";

export function evaluateCardUniqueness(cards: readonly CardRow[]): Evidence {
  const valid = new Map<string, number>();
  const versions = new Set<string>();
  const bad: unknown[] = [];
  for (const c of cards) {
    const v = `${c.candidateId}|${c.version}`;
    if (versions.has(v)) bad.push({ candidateId: c.candidateId, version: c.version, problem: "same card version twice" });
    versions.add(v);
    if (c.status === "valid") valid.set(c.candidateId, (valid.get(c.candidateId) ?? 0) + 1);
  }
  for (const [candidateId, n] of valid) if (n > 1) bad.push({ candidateId, validCards: n, problem: "more than one valid card" });
  return evidence("public-api", "cards export: at most one valid card per candidate, no version twice", cards.length, bad);
}

export function evaluateCardCoverage(expected: readonly string[], cards: readonly CardRow[]): Evidence {
  const valid = new Map<string, number>();
  for (const c of cards) if (c.status === "valid") valid.set(c.candidateId, (valid.get(c.candidateId) ?? 0) + 1);
  const bad: unknown[] = [];
  for (const id of expected) if ((valid.get(id) ?? 0) !== 1) bad.push({ candidateId: id, validCards: valid.get(id) ?? 0 });
  const known = new Set(expected);
  for (const id of valid.keys()) if (!known.has(id)) bad.push({ candidateId: id, problem: "card for a candidate the scenario did not expect" });
  return evidence("runner-oracle", "every candidate the scenario seated holds exactly one valid card (no gaps)", expected.length, bad);
}

// Keys restart with the ids at every reset, so a file from an earlier run would satisfy a bare "exists".
// The runner empties the card bucket on reset (see reset.ts); a zero-byte object also fails.
export function evaluatePdfSizes(cards: readonly CardRow[], sizes: readonly (number | null)[]): Evidence {
  const bad: unknown[] = [];
  cards.forEach((c, j) => {
    const size = sizes[j];
    if (size === null || size === undefined) bad.push({ candidateId: c.candidateId, version: c.version, objectKey: c.objectKey, problem: "PDF missing" });
    else if (size === 0) bad.push({ candidateId: c.candidateId, version: c.version, objectKey: c.objectKey, problem: "PDF is empty" });
  });
  return evidence("object-store", "every card's PDF exists in the object store and is not empty", cards.length, bad, cards.length);
}

async function evaluatePdfs(env: CheckEnv, cards: readonly CardRow[]): Promise<Evidence> {
  const sizes: (number | null)[] = [];
  for (let i = 0; i < cards.length; i += 32) {
    sizes.push(...(await Promise.all(cards.slice(i, i + 32).map((c) => env.s3.size(CARD_BUCKET, c.objectKey)))));
  }
  return evaluatePdfSizes(cards, sizes);
}

async function evaluateOldTokens(env: CheckEnv, tokens: readonly string[], notes: string[], blockers: string[]): Promise<Evidence | null> {
  const bad: unknown[] = [];
  let checked = 0;
  for (const t of tokens.slice(0, 200)) {
    try {
      const res = await env.api.lookup.verify(t);
      const code = (res.body as { error?: { code?: string } } | null)?.error?.code;
      if (res.status === 404 && code === "ROUTE_NOT_FOUND") { blockers.push("old QR tokens not checked: the lookup verify route answered ROUTE_NOT_FOUND"); return null; }
      checked++;
      const body = lookupApi.VerifyResponseSchema.safeParse(res.body);
      if (res.status === 200 && (!body.success || body.data.valid)) bad.push({ token: t.slice(0, 8), problem: "old token still verifies as valid" });
    } catch (err) {
      blockers.push(`lookup verify: ${errorText(err)}`);
      return null;
    }
  }
  return evidence("public-api", "every replaced card's QR token verifies as invalid", checked, bad);
}

export async function checkInv8(env: CheckEnv): Promise<CheckOutput> {
  let cards: CardRow[];
  try {
    cards = z.array(admitcardApi.CardExportItemSchema).parse(await env.api.admitcard.cards());
  } catch (err) {
    return { evidence: [], blockers: [`cards export: ${errorText(err)}`] };
  }
  const notes: string[] = [];
  const blockers: string[] = [];
  const ev = [evaluateCardUniqueness(cards)];
  // Coverage only means something when the scenario says who must hold a card.
  if (env.world.cardsExpectedFor.length > 0) ev.push(evaluateCardCoverage(env.world.cardsExpectedFor, cards));
  try {
    ev.push(await evaluatePdfs(env, cards));
  } catch (err) {
    blockers.push(`object store: ${errorText(err)}`);
  }
  if (env.world.oldQrTokens.length > 0) {
    const t = await evaluateOldTokens(env, env.world.oldQrTokens, notes, blockers);
    if (t) ev.push(t);
  }
  const out: CheckOutput = { evidence: ev, blockers, notes };
  if (cards.length === 0 && env.world.cardsExpectedFor.length === 0) out.empty = "no admit cards issued";
  return out;
}
