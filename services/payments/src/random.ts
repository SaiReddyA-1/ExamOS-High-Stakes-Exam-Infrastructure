import { randomInt } from "node:crypto";

/** A number in [0, 1) for back-off jitter. */
export const randomUnit = (): number => randomInt(0, 1_000_000) / 1_000_000;
