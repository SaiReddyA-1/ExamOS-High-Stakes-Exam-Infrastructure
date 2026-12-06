import { connect, type AmqpConnectionManager, type ChannelWrapper } from "amqp-connection-manager";
import type { Channel, ChannelModel, ConfirmChannel, Options } from "amqplib";
import type { BusDeps } from "./deps.js";
import { assertDeclaredTopology } from "./topology.js";

const PUBLISH_TIMEOUT_MS = 10_000;
const HEAL_CHECK_MS = 2_000;

interface ManagedConnection {
  manager: AmqpConnectionManager;
  wrappers: ChannelWrapper[];
  publisher?: ChannelWrapper;
}

const connections = new Map<string, ManagedConnection>();
const stopHooks = new Set<() => Promise<void>>();
let closing = false;

/** The vhost only: the URL carries a password and must never reach a log line. */
function vhostOf(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.slice(1)) || "/";
  } catch {
    return "unknown";
  }
}

function openManager(deps: BusDeps): AmqpConnectionManager {
  const vhost = vhostOf(deps.amqpUrl);
  // Reconnects forever; the wait between tries is 1 s so a restarted broker is picked up quickly.
  const manager = connect([deps.amqpUrl], { heartbeatIntervalInSeconds: 5, reconnectTimeInSeconds: 1 });
  manager.on("connect", () => deps.logger.info({ vhost }, "amqp connected"));
  manager.on("disconnect", ({ err }) => deps.logger.warn({ vhost, reason: err?.message }, "amqp disconnected"));
  manager.on("connectFailed", ({ err }) => deps.logger.debug({ vhost, reason: err.message }, "amqp connect failed"));
  manager.on("blocked", ({ reason }) => deps.logger.warn({ vhost, reason }, "amqp connection blocked"));
  return manager;
}

function getConnection(deps: BusDeps): ManagedConnection {
  const existing = connections.get(deps.amqpUrl);
  if (existing) return existing;
  const entry: ManagedConnection = { manager: openManager(deps), wrappers: [] };
  connections.set(deps.amqpUrl, entry);
  return entry;
}

function getPublisher(deps: BusDeps): ChannelWrapper {
  const entry = getConnection(deps);
  entry.publisher ??= createManagedChannel(deps, "publisher", assertDeclaredTopology);
  return entry.publisher;
}

/**
 * A confirm channel whose `setup` runs on every (re)connect. amqp-connection-manager only replaces a
 * channel when the whole connection drops, so a channel closed by the broker while the connection
 * stays up (a protocol error) would stay dead: the heal check forces a reconnect in that case.
 */
export function createManagedChannel(
  deps: BusDeps,
  name: string,
  setup: (channel: ConfirmChannel) => Promise<void>,
): ChannelWrapper {
  const entry = getConnection(deps);
  const { manager } = entry;
  let current: Channel | undefined;
  let currentConnection: ChannelModel | undefined;
  const wrapper = manager.createChannel({
    name,
    confirm: true,
    publishTimeout: PUBLISH_TIMEOUT_MS,
    setup: async (channel: ConfirmChannel) => {
      current = channel;
      currentConnection = manager.connection;
      channel.on("error", (err: Error) => deps.logger.warn({ channel: name, reason: err.message }, "amqp channel error"));
      channel.on("close", () => {
        setTimeout(() => {
          if (closing || current !== channel) return;
          if (manager.isConnected() && manager.connection === currentConnection) {
            deps.logger.warn({ channel: name }, "amqp channel closed while connected, reconnecting");
            manager.reconnect();
          }
        }, HEAL_CHECK_MS).unref();
      });
      await setup(channel);
    },
  });
  wrapper.on("error", (err) => deps.logger.error({ channel: name, reason: String(err) }, "amqp channel setup failed"));
  entry.wrappers.push(wrapper);
  return wrapper;
}

/**
 * Boot step for every service and worker, before it emits or consumes: opens the publisher channel
 * and resolves once its setup has asserted the whole declared topology on the broker. Every channel
 * asserts it again on each reconnect, so this only makes the first assert happen, and finish, at boot.
 */
export async function assertTopology(deps: BusDeps): Promise<void> {
  await getPublisher(deps).waitForConnect();
}

/** True when the publisher channel exists and the connection is up. Opens both on first use. */
export function isBusConnected(deps: BusDeps): boolean {
  getPublisher(deps);
  return getConnection(deps).manager.isConnected();
}

/**
 * The broker's own count of ready messages, read with a passive declare on a short-lived channel. Unlike the
 * management API (statistics refreshed about every 5 s, later under load: G1-lite saw 0 for more than 5 s while
 * 1,600 messages waited), this is the queue's current length. null when the bus is down or the queue is missing.
 */
const countChannels = new WeakMap<ChannelModel, Promise<Channel>>();

export async function readyCount(deps: BusDeps, queue: string): Promise<number | null> {
  const { manager } = getConnection(deps);
  const connection = manager.connection;
  if (!manager.isConnected() || !connection) return null;
  try {
    // One channel per connection, kept: opening one per poll would churn channels on a broker already under load.
    let channel = countChannels.get(connection);
    if (!channel) {
      const created = connection.createChannel();
      countChannels.set(connection, created);
      created.then((c) => {
        c.on("error", () => undefined);   // a missing queue closes the channel with 404: an answer, not a fault
        c.on("close", () => { if (countChannels.get(connection) === created) countChannels.delete(connection); });
      }, () => countChannels.delete(connection));
      channel = created;
    }
    const ok = await (await channel).checkQueue(queue);
    return ok.messageCount;
  } catch {
    return null;
  }
}
/**
 * Publishes one persistent message and resolves only when the broker has confirmed it.
 * While the broker is away the message waits in memory; after 10 s the promise rejects
 * (the message may still arrive later, which at-least-once delivery allows).
 */
export async function publishConfirmed(
  deps: BusDeps,
  exchange: string,
  routingKey: string,
  content: Buffer,
  options: Options.Publish,
): Promise<void> {
  await getPublisher(deps).publish(exchange, routingKey, content, { ...options, persistent: true });
}

/** Registers work to stop before connections close (relay loops). */
export function onBusClose(hook: () => Promise<void>): void {
  stopHooks.add(hook);
}

/** Stops relays and consumers and closes every connection. For tests and graceful shutdown. */
export async function closeBus(): Promise<void> {
  closing = true;
  try {
    await Promise.all([...stopHooks].map((hook) => hook()));
    stopHooks.clear();
    for (const entry of connections.values()) {
      await Promise.allSettled(entry.wrappers.map((wrapper) => wrapper.close()));
      await entry.manager.close();
    }
    connections.clear();
  } finally {
    closing = false;
  }
}
