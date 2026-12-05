// Exact integer helpers for the frozen normalisation arithmetic (TASKS.md "Contracts").

// a / b rounded half away from zero. This is PostgreSQL's round() rule for numeric.
export function roundDiv(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new RangeError("roundDiv by zero");
  const negative = (a < 0n) !== (b < 0n);
  const absA = a < 0n ? -a : a;
  const absB = b < 0n ? -b : b;
  const q = (2n * absA + absB) / (2n * absB);
  return negative ? -q : q;
}

// Largest r with r * r <= n (Newton's method on BigInt).
export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new RangeError("isqrt of a negative number");
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) break;
    x = y;
  }
  while (x * x > n) x -= 1n;
  while ((x + 1n) * (x + 1n) <= n) x += 1n;
  return x;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

// "-0.25" at scale 2 gives -25n. More fractional digits than the scale is an error,
// never a silent rounding.
export function parseScaled(text: string, scale: number): bigint {
  const m = DECIMAL.exec(text.trim());
  if (!m) throw new RangeError(`not a decimal: ${JSON.stringify(text)}`);
  const frac = m[3] ?? "";
  if (frac.length > scale) throw new RangeError(`${text} has more than ${scale} decimal places`);
  const magnitude = BigInt(m[2] ?? "0") * 10n ** BigInt(scale) + BigInt(frac.padEnd(scale, "0") || "0");
  return m[1] === "-" ? -magnitude : magnitude;
}

// -3n at scale 2 gives "-0.03".
export function formatScaled(value: bigint, scale: number): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(scale + 1, "0");
  const intPart = digits.slice(0, digits.length - scale);
  const fracPart = digits.slice(digits.length - scale);
  const body = scale > 0 ? `${intPart}.${fracPart}` : intPart;
  return negative ? `-${body}` : body;
}
