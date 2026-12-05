/**
 * A process-wide shared or exclusive slot around message handlers. Ordinary messages run side by side
 * (shared). A suspect (a copy republished after a crash redelivery) runs alone (exclusive): every
 * handler in the process finishes first, and none starts until it is done. When a poison message kills
 * the process, every message whose handler was running at that moment is counted, so the neighbours of
 * a poison message get counted once with it. Running each suspect alone means only the real poison
 * message keeps killing the process and keeps being counted; its neighbours succeed on their first
 * suspect run. Waiters are served in arrival order, so an exclusive waiter is not starved.
 */
interface Waiter {
  exclusive: boolean;
  grant: () => void;
}

let running = 0;
let exclusiveHeld = false;
const waiters: Waiter[] = [];

function serve(): void {
  for (let next = waiters[0]; next !== undefined; next = waiters[0]) {
    if (next.exclusive) {
      if (running > 0 || exclusiveHeld) return;
      waiters.shift();
      exclusiveHeld = true;
      next.grant();
      return;
    }
    if (exclusiveHeld) return;
    waiters.shift();
    running += 1;
    next.grant();
  }
}

/** Waits for a slot and returns its release function (safe to call twice). */
export function acquireHandlerSlot(exclusive: boolean): Promise<() => void> {
  return new Promise((resolve) => {
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      if (exclusive) exclusiveHeld = false;
      else running -= 1;
      serve();
    };
    waiters.push({ exclusive, grant: () => resolve(release) });
    serve();
  });
}
