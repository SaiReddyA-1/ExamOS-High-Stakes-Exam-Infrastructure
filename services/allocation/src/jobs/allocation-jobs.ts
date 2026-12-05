import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { AllocationJobSchema, type Envelope } from "@ph/contracts";
import { PermanentError } from "@ph/platform";
import { executeFullRun } from "../usecases/run-full.js";

/**
 * allocation.jobs handler. The payload is checked here as well as in the platform wrapper (audit C7):
 * a malformed job can never succeed, so it goes to the dead-letter queue without retries.
 */
export async function handleAllocationJob(db: NodePgDatabase, producer: string, env: Envelope): Promise<void> {
  const parsed = AllocationJobSchema.safeParse(env.payload);
  if (!parsed.success) throw new PermanentError(`invalid allocation job: ${parsed.error.message}`);
  if (parsed.data.kind === "amendment") throw new PermanentError("amendment runs are built in package P2-C");
  await executeFullRun(db, parsed.data.runId, producer);
}
