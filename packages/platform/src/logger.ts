import pino from "pino";
import { hasTrace, currentTraceId } from "./trace.js";

let serviceName = "unknown";

export function setServiceName(name: string): void {
  serviceName = name;
}

// A plain object with write() so tests can capture lines through process.stdout.write.
const sink = {
  write(line: string): void {
    process.stdout.write(line);
  },
};

/** JSON logger. Adds `service` and, inside a request, message or tick, `traceId`. */
export const logger: pino.Logger = pino(
  {
    level: "info",
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    mixin: () => (hasTrace() ? { service: serviceName, traceId: currentTraceId() } : { service: serviceName }),
  },
  sink,
);

export function setLogLevel(level: string): void {
  logger.level = level;
}
