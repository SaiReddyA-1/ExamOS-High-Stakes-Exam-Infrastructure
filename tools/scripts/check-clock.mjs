// Fails when application code reads the system clock outside the clock module.
// Test files may build a fixed date from a literal. Run: node tools/scripts/check-clock.mjs
// Scope: .ts and .tsx files. Build tooling in .mjs files is not application code.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname } from "node:path";

const ALLOWED_FILES = ["packages/platform/src/clock.ts", "web/src/lib/clock.ts"];
const ALLOWED = ALLOWED_FILES.join(" or ");
// Patterns are assembled so this file does not match itself.
const BS = String.fromCharCode(92);
const nowCall = new RegExp("Date" + BS + ".now" + BS + "s*" + BS + "(");
const newDate = new RegExp("new " + "Date" + BS + "s*" + BS + "(");
const newDateLiteral = new RegExp("new " + "Date" + BS + "s*" + BS + "(" + BS + "s*([\"'`]|" + BS + "d)");

function isTestFile(file) {
  return /(^|\/)test\//.test(file) || /\.test\.tsx?$/.test(file);
}

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter(Boolean)
  .filter((f) => [".ts", ".tsx"].includes(extname(f)) && !ALLOWED_FILES.includes(f));

let failures = 0;
for (const file of files) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  text.split("\n").forEach((line, i) => {
    const bad =
      nowCall.test(line) || (newDate.test(line) && !(isTestFile(file) && newDateLiteral.test(line)));
    if (bad) {
      failures += 1;
      console.error(`${file}:${i + 1}: system clock read outside ${ALLOWED}`);
    }
  });
}

if (failures > 0) {
  console.error(`check-clock: ${failures} problem(s)`);
  process.exit(1);
}
console.log(`check-clock: ok (${files.length} files)`);
