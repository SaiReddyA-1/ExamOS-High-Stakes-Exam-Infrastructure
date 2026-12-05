import type { Channel } from "amqplib";
import {
  EVENTS_EXCHANGE,
  JOBS_EXCHANGE,
  JOB_QUEUES,
  QUEUE_MAX_PRIORITY,
  WAIT_TIERS,
  dlqFor,
  type QueueName,
} from "@ph/contracts";

// RabbitMQ 4 refuses transient non-exclusive queues, and a restart must lose nothing: every queue is durable.

async function assertQueueWithDlq(channel: Channel, queue: string, args: Record<string, unknown>): Promise<void> {
  await channel.assertQueue(queue, { durable: true, arguments: args });
  await channel.assertQueue(dlqFor(queue), { durable: true });
}

function jobQueueArgs(queue: QueueName): Record<string, unknown> {
  const maxPriority = QUEUE_MAX_PRIORITY[queue];
  return maxPriority === undefined ? {} : { "x-max-priority": maxPriority };
}

/**
 * Asserted on every (re)connect of every channel: both exchanges, the wait tiers, and every job
 * queue with its dead-letter queue. Job queues are declared by producers too, so a job published
 * before any worker has started is stored, not dropped as unroutable.
 */
export async function assertBaseTopology(channel: Channel): Promise<void> {
  await channel.assertExchange(EVENTS_EXCHANGE, "topic", { durable: true });
  await channel.assertExchange(JOBS_EXCHANGE, "direct", { durable: true });
  for (const tier of WAIT_TIERS) {
    await channel.assertExchange(tier.name, "fanout", { durable: true });
    await channel.assertQueue(tier.name, {
      durable: true,
      arguments: { "x-message-ttl": tier.ttlMs, "x-dead-letter-exchange": "" },
    });
    await channel.bindQueue(tier.name, tier.name, "");
  }
  for (const queue of JOB_QUEUES) {
    await assertQueueWithDlq(channel, queue, jobQueueArgs(queue));
    await channel.bindQueue(queue, JOBS_EXCHANGE, queue);
  }
}

/** A service's events queue, bound to exactly the routing keys (`<type>.v<n>`) it consumes. */
export async function assertEventsQueue(channel: Channel, queue: string, routingKeys: string[]): Promise<void> {
  await assertQueueWithDlq(channel, queue, {});
  for (const key of routingKeys) {
    await channel.bindQueue(queue, EVENTS_EXCHANGE, key);
  }
}
