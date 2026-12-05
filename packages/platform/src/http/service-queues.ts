import { consumedQueuesOf, dlqFor } from "@ph/contracts";

// Queues each service consumes come from the declared topology in @ph/contracts. Dead letters are `<queue>.dlq`.
export const dlqOf = dlqFor;

export function queuesOf(service: string, override?: string[]): string[] {
  return override ?? consumedQueuesOf(service);
}
