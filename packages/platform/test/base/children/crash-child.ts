import { crashPoint, initPlatform, loadConfig } from "../../../src/index.js";

// Visits a crash point in a loop and reports each visit. If the fault plan says so, the process dies with SIGKILL.
// One visit at a time, and the next starts only after the line is flushed, so a killed process has
// reported exactly the visits that passed (pipe writes are asynchronous on Windows).
initPlatform(loadConfig());
const point = process.env.CRASH_POINT ?? "test.point";
const stopAt = setTimeout(() => process.exit(0), 6000);
stopAt.unref();
let visits = 0;
for (;;) {
  await crashPoint(point);
  visits += 1;
  await new Promise<void>((resolve) => process.stdout.write(`${JSON.stringify({ visits })}\n`, () => resolve()));
  await new Promise((resolve) => setTimeout(resolve, 20));
  if (visits >= 300) process.exit(0);
}
