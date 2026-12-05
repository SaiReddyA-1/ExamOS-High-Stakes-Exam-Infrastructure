import { RuleError } from "./errors.js";

// Marks are integer hundredths in TypeScript. These helpers are the only place that turns them into
// decimal strings and back, so no mark ever passes through floating point arithmetic.

const DECIMAL = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;

/** "-0.25" gives -25, "1" gives 100. More than 2 decimal places is refused, never rounded. */
export function parseHundredths(text: string): number {
  const m = DECIMAL.exec(text.trim());
  if (!m) throw new RuleError("BAD_DECIMAL", `not a decimal with at most 2 places: ${JSON.stringify(text)}`);
  const whole = Number(m[2]);
  const frac = Number((m[3] ?? "").padEnd(2, "0"));
  const magnitude = whole * 100 + frac;
  if (!Number.isSafeInteger(magnitude)) throw new RuleError("BAD_DECIMAL", `decimal out of range: ${text}`);
  return m[1] === "-" && magnitude !== 0 ? -magnitude : magnitude;
}

/** -3 gives "-0.03", 7250 gives "72.50". */
export function formatHundredths(value: number): string {
  if (!Number.isSafeInteger(value)) throw new RangeError(`not an integer number of hundredths: ${value}`);
  const negative = value < 0;
  const digits = String(Math.abs(value)).padStart(3, "0");
  const body = `${digits.slice(0, -2)}.${digits.slice(-2)}`;
  return negative ? `-${body}` : body;
}
