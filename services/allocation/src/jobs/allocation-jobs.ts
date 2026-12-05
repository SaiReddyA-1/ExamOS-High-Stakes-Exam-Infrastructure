import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { AllocationJobSchema, type Envelope } from "@ph/contracts";
import { PermanentError } from "@ph/platform";
import { executeFullRun } from "../usecases/run-full.js";

/**
 * allocation.jobs handler. The platform wrapper already dead-letters a payload that does not match
 * AllocationJobSchema (audit C7); the parse here only narrows the type for the dispatch below.
 */
export async function handleAllocationJob(db: NodePgDatabase, producer: string, env: Envelope): Promise<void> {
  const parsed = AllocationJobSchema.safeParse(env.payload);
  if (!parsed.success) throw new PermanentError(`invalid allocation job: ${parsed.error.message}`);
  if (parsed.data.kind === "amendment") throw new PermanentError("amendment runs are built in package P2-C");
  await executeFullRun(db, parsed.data.runId, producer);
}
