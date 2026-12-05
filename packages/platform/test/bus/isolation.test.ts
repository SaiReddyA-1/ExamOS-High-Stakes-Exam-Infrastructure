// The handler slot: shared slots run together, an exclusive slot waits for them and runs alone, arrival order is kept.
import { describe, expect, it } from "vitest";
import { acquireHandlerSlot } from "../../src/bus/isolation.js";

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

describe("acquireHandlerSlot", () => {
  it("runs shared slots side by side and an exclusive one alone, in arrival order", async () => {
    const events: string[] = [];
    const a = await acquireHandlerSlot(false);
    const b = await acquireHandlerSlot(false);
    events.push("a+b running");
    const ex = acquireHandlerSlot(true).then((release) => { events.push("exclusive"); return release; });
    const late = acquireHandlerSlot(false).then((release) => { events.push("late shared"); return release; });
    await tick();
    expect(events).toEqual(["a+b running"]);
    a();
    await tick();
    expect(events).toEqual(["a+b running"]);
    b();
    const releaseEx = await ex;
    await tick();
    // The shared waiter that came after the exclusive one waits for it.
    expect(events).toEqual(["a+b running", "exclusive"]);
    releaseEx();
    releaseEx();
    (await late)();
    expect(events).toEqual(["a+b running", "exclusive", "late shared"]);
    // Everything released: a new exclusive slot is granted at once.
    (await acquireHandlerSlot(true))();
  });
});
