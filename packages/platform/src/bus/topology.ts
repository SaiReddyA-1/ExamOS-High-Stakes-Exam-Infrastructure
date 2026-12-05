import type { Channel } from "amqplib";
import { EVENTS_EXCHANGE, dlqFor, declaredTopology, type Topology } from "@ph/contracts";

// RabbitMQ 4 refuses transient non-exclusive queues, and a restart must lose nothing: every queue is durable.

let cached: Topology | undefined;

/**
 * Asserted on every (re)connect of every channel, before anything is published or consumed on it:
 * the whole declared topology from `@ph/contracts` (both exchanges, the wait tiers, every job queue
 * and every service's events queue with all its bindings, each with its dead-letter queue). Every
 * assert is idempotent. Because each process declares every consumer's queue, an event published
 * before its consumer has ever started waits in the consumer's queue instead of being dropped.
 */
export async function assertDeclaredTopology(channel: Channel): Promise<void> {
  cached ??= declaredTopology();
  for (const exchange of cached.exchanges) {
    await channel.assertExchange(exchange.name, exchange.type, { durable: true });
  }
  for (const queue of cached.queues) {
    await channel.assertQueue(queue.name, { durable: true, arguments: queue.arguments });
  }
  for (const binding of cached.bindings) {
    await channel.bindQueue(binding.queue, binding.exchange, binding.routingKey);
  }
  for (const binding of cached.retiredBindings) {
    await channel.unbindQueue(binding.queue, binding.exchange, binding.routingKey);
  }
}

/**
 * An events queue bound to extra routing keys, for a consumer that is not in the declared table
 * (platform tests use their own service names). Declared services never need it.
 */
export async function assertEventsQueue(channel: Channel, queue: string, routingKeys: string[]): Promise<void> {
  await channel.assertQueue(queue, { durable: true, arguments: {} });
  await channel.assertQueue(dlqFor(queue), { durable: true });
  for (const key of routingKeys) {
    await channel.bindQueue(queue, EVENTS_EXCHANGE, key);
  }
}
