import { crashPoint, initPlatform, loadConfig } from "../../../src/index.js";

// Visits a crash point in a loop and reports each visit. If the fault plan says so, the process dies with SIGKILL.
initPlatform(loadConfig());
const point = process.env.CRASH_POINT ?? "test.point";
let visits = 0;
const timer = setInterval(() => {
  void (async () => {
    await crashPoint(point);
    visits += 1;
    process.stdout.write(`${JSON.stringify({ visits })}\n`);
  })();
}, 20);
timer.unref();
setTimeout(() => process.exit(0), 6000);
