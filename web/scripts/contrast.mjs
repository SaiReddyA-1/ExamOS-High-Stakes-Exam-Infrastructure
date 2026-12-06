// WCAG 2.2 contrast check for the design tokens. Exits non-zero if any pair is below its minimum.
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const T = { bg: "#f6f5f1", surface: "#ffffff", sunken: "#edebe4", inverse: "#18212b", text: "#18212b", muted: "#4f5967", primary: "#1b4379", primaryTint: "#e5ecf6", accent: "#a8500a", danger: "#a3261f", onInverseMuted: "#b8c2ce", focus: "#0b57d0", focusInverse: "#a9c7ff", border: "#d8d5cb", borderStrong: "#7c8490" };
const tones = { success: ["#17603a", "#e4f1e8"], warning: ["#7a4a00", "#faefd6"], danger: ["#9b231c", "#fbe8e6"], info: ["#1b4e8a", "#e4edf8"], neutral: ["#434d5a", "#eaecef"] };
const pairs = [
  ["text/bg", T.text, T.bg, 4.5], ["text/surface", T.text, T.surface, 4.5], ["muted/bg", T.muted, T.bg, 4.5], ["muted/surface", T.muted, T.surface, 4.5],
  ["muted/sunken", T.muted, T.sunken, 4.5], ["primary/surface", T.primary, T.surface, 4.5], ["primary/bg", T.primary, T.bg, 4.5], ["white/primary", "#ffffff", T.primary, 4.5],
  ["white/danger", "#ffffff", T.danger, 4.5], ["white/accent", "#ffffff", T.accent, 4.5], ["accent/surface", T.accent, T.surface, 4.5], ["accent/bg", T.accent, T.bg, 4.5],
  ["onInverseMuted/inverse", T.onInverseMuted, T.inverse, 4.5], ["focusInverse/inverse (fact keys)", T.focusInverse, T.inverse, 4.5],
  ["borderStrong/surface (input)", T.borderStrong, T.surface, 3], ["focus/surface", T.focus, T.surface, 3], ["focus/bg", T.focus, T.bg, 3], ["focusInverse/inverse", T.focusInverse, T.inverse, 3],
  ["primary/primaryTint", T.primary, T.primaryTint, 4.5], ["white/inverse", "#ffffff", T.inverse, 4.5],
];
for (const [name, [fg, bg]] of Object.entries(tones)) {
  pairs.push([`${name} text/tint`, fg, bg, 4.5], [`${name} text/surface`, fg, T.surface, 4.5]);
}
let bad = 0;
for (const [n, a, b, min] of pairs) {
  const r = ratio(a, b);
  const ok = r >= min;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${n.padEnd(36)} ${(Math.floor(r * 100) / 100).toFixed(2)} (min ${min})`);
}
process.exit(bad ? 1 : 0);
