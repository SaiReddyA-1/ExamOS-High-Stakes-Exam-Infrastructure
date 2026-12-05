// The last step of every scenario: wait for quiet queues, then make sure nothing the
// scenario depended on is parked in a dead-letter queue or still sitting in an outbox.
// The counts go into the scenario's evidence; anything unexpected fails the scenario.
import { AssertionFailed } from "../../expect.js";
import { evaluateDeadLetters, evaluateOutbox, readBacklog } from "../../invariants/backlog.js";
import type { Ctx } from "../../scenario.js";
import { realNow, sleep } from "../../time.js";

export async function finish(ctx: Ctx, evidence: Record<string, number | string>): Promise<Record<string, number | string>> {
  await ctx.quiesce();
  // Outbox rows commit before the relay publishes them; give the relay a short window.
  const deadline = realNow() + 20_000;
  let backlog = await readBacklog(ctx.api);
  while (evaluateOutbox(backlog.backlogs).violations > 0 && realNow() < deadline) {
    await sleep(500);
    backlog = await readBacklog(ctx.api);
  }
  if (evaluateOutbox(backlog.backlogs).violations > 0) { await ctx.quiesce(); backlog = await readBacklog(ctx.api); }
  const dlq = evaluateDeadLetters(backlog.backlogs, ctx.world.expectedDeadLetters);
  const outbox = evaluateOutbox(backlog.backlogs);
  const out = {
    ...evidence,
    deadLetterQueues: dlq.checked,
    unexpectedDeadLetters: dlq.violations,
    outboxReported: outbox.checked > 0 ? `${outbox.checked} services` : "not reported yet",
    outboxUnpublished: outbox.violations,
  };
  ctx.log("backlog after the scenario", { dlq: dlq.sample, outbox: outbox.sample, unreachable: backlog.unreachable });
  if (dlq.violations > 0) throw new AssertionFailed(`messages parked in dead-letter queues: ${JSON.stringify(dlq.sample)}`);
  if (outbox.violations > 0) throw new AssertionFailed(`outbox rows still unpublished: ${JSON.stringify(outbox.sample)}`);
  return out;
}
