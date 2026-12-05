import { clock, initPlatform, loadConfig } from "../../../src/index.js";

// Prints the clock state every 50 ms so a test in another process can watch the offset change.
initPlatform(loadConfig());
setInterval(() => {
  process.stdout.write(`${JSON.stringify({ offset: clock.offset(), real: clock.realNow(), now: clock.now().getTime() })}\n`);
}, 50);
