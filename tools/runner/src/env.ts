// Everything a scenario or a check talks to, built once from the runner config.
import { signToken } from "./auth.js";
import type { Chaos } from "./chaos.js";
import { createChaos } from "./chaos.js";
import { createServiceClients } from "./clients/services.js";
import type { ServiceClients } from "./clients/services.js";
import { createSimulatorClients } from "./clients/simulators.js";
import type { SimulatorClients } from "./clients/simulators.js";
import { createRunnerClock } from "./clock.js";
import type { RunnerClock } from "./clock.js";
import type { RunnerConfig } from "./config.js";
import type { Role } from "./contract-shapes.js";
import type { Log } from "./log.js";
import { createMgmtSource, quiesce } from "./quiesce.js";
import type { MgmtSource } from "./quiesce.js";
import { createReadOnlyS3 } from "./s3.js";
import type { ReadOnlyS3 } from "./s3.js";

export interface Tokens {
  controller: string;
  candidate(candidateId: string): string;
  staff(role: Exclude<Role, "candidate">, sub: string, departmentId?: string): string;
}

export interface RunnerEnv {
  config: RunnerConfig;
  api: ServiceClients;
  sims: SimulatorClients;
  s3: ReadOnlyS3;
  clock: RunnerClock;
  tokens: Tokens;
  log: Log;
  mgmt: MgmtSource | null;
  chaos(): Promise<Chaos>;
  quiesce(timeoutMs?: number): Promise<{ polls: number; ms: number }>;
  close(): void;
}

export function createTokens(secret: string): Tokens {
  return {
    controller: signToken({ sub: "runner", role: "controller" }, secret),
    candidate: (candidateId) => signToken({ sub: candidateId, role: "candidate" }, secret),
    staff: (role, sub, departmentId) => signToken(departmentId ? { sub, role, departmentId } : { sub, role }, secret),
  };
}

export function createRunnerEnv(config: RunnerConfig, log: Log): RunnerEnv {
  const tokens = createTokens(config.jwtSecret);
  const api = createServiceClients(config.services, tokens.controller, config.httpTimeoutMs);
  const sims = createSimulatorClients(config.simulators, tokens.controller, config.httpTimeoutMs);
  const mgmt = config.rabbitMgmtUrl && config.rabbitUrl ? createMgmtSource(config.rabbitMgmtUrl, config.rabbitUrl, 5000) : null;
  const s3 = createReadOnlyS3(config.s3);
  let chaos: Promise<Chaos> | null = null;
  return {
    config, api, sims, s3, tokens, log, mgmt,
    clock: createRunnerClock(api),
    chaos: () => (chaos ??= createChaos({ slot: config.slot, socketPath: config.dockerSocket, project: config.composeProject, log })),
    quiesce: (timeoutMs) => quiesce({ services: api, mgmt, log, timeoutMs: Math.max(timeoutMs ?? 0, config.quiesceTimeoutMs), stableMs: config.quiesceStableMs, expectedIdle: config.quiesceIdleQueues }),
    close: () => s3.close(),
  };
}
