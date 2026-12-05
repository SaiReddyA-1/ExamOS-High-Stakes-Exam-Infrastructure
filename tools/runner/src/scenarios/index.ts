// Scenario registry. Scenario modules (sNN.ts) are written by P1-G, P2-F and later
// packages; each one is added to SCENARIOS. Selectors map to brief levels.
import type { Scenario, ScenarioId } from "../scenario.js";

export const SCENARIOS: Scenario[] = [];

export const SELECTORS: Record<string, ScenarioId[]> = {
  minimum: [1, 2, 4, 7, 10],
  strong: [3, 5, 9, 11, 12, 13, 16],
  outstanding: [14, 15, 17, 18],
};

const ALL_IDS: ScenarioId[] = [...Array.from({ length: 18 }, (_, i) => i + 1), "chaos"];

export class SelectorError extends Error {
  override name = "SelectorError";
}

export function resolveSelector(selector: string): ScenarioId[] {
  if (selector === "all") return ALL_IDS;
  if (selector === "chaos") return ["chaos"];
  const named = SELECTORS[selector];
  if (named) return named;
  const n = Number(selector);
  if (Number.isInteger(n) && n >= 1 && n <= 18) return [n];
  throw new SelectorError(`unknown scenario selector "${selector}" (use a number 1 to 18, all, minimum, strong, outstanding or chaos)`);
}

export function findScenario(id: ScenarioId, registry: readonly Scenario[] = SCENARIOS): Scenario | undefined {
  return registry.find((s) => s.id === id);
}
