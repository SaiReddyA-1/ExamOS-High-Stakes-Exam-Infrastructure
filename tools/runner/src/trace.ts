// `runner trace <traceId>`: asks every service for the outbox and inbox rows of one trace.
// A first version for wave 0; P3-C turns it into an ordered timeline.
import type { ServiceClients } from "./clients/services.js";
import type { ServiceName } from "./config.js";
import { errorText } from "./invariants/types.js";

export async function traceAcross(api: ServiceClients, traceId: string): Promise<string> {
  const entries = Object.entries(api) as [ServiceName, ServiceClients[ServiceName]][];
  const results = await Promise.all(entries.map(async ([name, svc]) => {
    try {
      return { name, body: await svc.trace(traceId) };
    } catch (err) {
      return { name, error: errorText(err) };
    }
  }));
  const lines = [`trace ${traceId}`];
  for (const r of results) {
    if ("error" in r) lines.push(`  ${r.name.padEnd(14)} ${r.error}`);
    else lines.push(`  ${r.name.padEnd(14)} ${JSON.stringify(r.body)}`);
  }
  return lines.join("\n");
}
