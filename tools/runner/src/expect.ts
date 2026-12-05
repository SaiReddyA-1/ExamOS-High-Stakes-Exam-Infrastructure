// Scenario assertions. A failed assertion ends the scenario run; the invariant checks
// still run afterwards so the scoreboard shows what the system looked like.
import { isDeepStrictEqual } from "node:util";

export class AssertionFailed extends Error {
  override name = "AssertionFailed";
}

export interface Expect {
  (condition: boolean, message: string): void;
  equal<T>(actual: T, expected: T, message: string): void;
  readonly count: number;
}

export function createExpect(): Expect {
  let count = 0;
  const check = (condition: boolean, message: string) => {
    count++;
    if (!condition) throw new AssertionFailed(message);
  };
  const equal = <T>(actual: T, expected: T, message: string) => {
    count++;
    if (!isDeepStrictEqual(actual, expected)) {
      throw new AssertionFailed(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  };
  return Object.defineProperties(check, {
    equal: { value: equal },
    count: { get: () => count },
  }) as Expect;
}
