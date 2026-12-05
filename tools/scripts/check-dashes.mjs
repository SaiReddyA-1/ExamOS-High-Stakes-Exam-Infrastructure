// Fails when a repository file contains an em dash or en dash, as a character
// or as an HTML or JavaScript escape. Run: node tools/scripts/check-dashes.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname } from "node:path";

// Patterns are built from code points so this file never contains a dash itself.
const EM = String.fromCharCode(0x2014);
const EN = String.fromCharCode(0x2013);
const BS = String.fromCharCode(92);
const needles = [
  EM,
  EN,
  "&m" + "dash;",
  "&n" + "dash;",
  "&#82" + "12;",
  "&#82" + "11;",
  "&#x20" + "14;",
  "&#x20" + "13;",
  BS + "u2014",
  BS + "u2013",
  BS + "u{2014}",
  BS + "u{2013}",
];

const skipExt = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".woff", ".woff2", ".zip"]);
const skipFiles = new Set(["package-lock.json"]);

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter(Boolean);

let failures = 0;
for (const file of files) {
  if (skipFiles.has(file) || skipExt.has(extname(file).toLowerCase())) continue;
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  text.split("\n").forEach((line, i) => {
    if (needles.some((n) => line.includes(n))) {
      failures += 1;
      console.error(`${file}:${i + 1}: dash character or escape found`);
    }
  });
}

if (failures > 0) {
  console.error(`check-dashes: ${failures} problem(s)`);
  process.exit(1);
}
console.log(`check-dashes: ok (${files.length} files)`);
