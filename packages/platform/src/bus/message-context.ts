import { AsyncLocalStorage } from "node:async_hooks";

interface InboxCounts {
  applied: number;
  duplicate: number;
}

const store = new AsyncLocalStorage<InboxCounts>();

/** Runs a message handler and returns what handleOnce reported inside it, for the per-message log line. */
export async function runCountingInbox(fn: () => Promise<void>): Promise<InboxCounts> {
  const counts: InboxCounts = { applied: 0, duplicate: 0 };
  await store.run(counts, fn);
  return counts;
}

/** Called by handleOnce after its transaction committed. Outside a message handler it does nothing. */
export function noteInboxResult(result: "applied" | "duplicate"): void {
  const counts = store.getStore();
  if (counts) counts[result] += 1;
}
