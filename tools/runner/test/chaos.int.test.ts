// Docker Engine API chaos against two throwaway containers of a private compose project
// label (never the shared phinfra stack). Skipped when Docker is not reachable.
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDockerChaos, dockerAvailable } from "../src/chaos.js";
import { createLog } from "../src/log.js";
import { waitFor } from "../src/time.js";

const socket = process.platform === "win32" ? "//./pipe/docker_engine" : "/var/run/docker.sock";
const PROJECT = "ph-runner-chaos-test";
const SERVICE = "dummy-worker";
const up = await dockerAvailable(socket);

function startDummy(n: number): void {
  const r = spawnSync("docker", [
    "run", "-d", "--name", `${PROJECT}-${SERVICE}-${n}`,
    "--label", `com.docker.compose.project=${PROJECT}`, "--label", `com.docker.compose.service=${SERVICE}`,
    "--label", `com.docker.compose.container-number=${n}`, "redis:7-alpine",
  ], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
}

function removeDummies(): void {
  for (const n of [1, 2]) spawnSync("docker", ["rm", "-f", `${PROJECT}-${SERVICE}-${n}`], { encoding: "utf8" });
}

describe.skipIf(!up)("docker chaos", () => {
  const chaos = createDockerChaos(socket, PROJECT, createLog(false));

  beforeAll(() => {
    removeDummies();
    startDummy(1);
    startDummy(2);
  });
  afterAll(removeDummies);

  it("lists copies by compose label", async () => {
    const list = await chaos.list(SERVICE);
    expect(list.map((t) => t.number)).toEqual([1, 2]);
    expect(list.every((t) => t.state === "running")).toBe(true);
  });

  it("kills exactly one copy with SIGKILL and leaves the other running", async () => {
    const killed = await chaos.killOne(SERVICE);
    expect(killed).toBe(`${PROJECT}-${SERVICE}-2`);
    const states = await waitFor(async () => {
      const l = await chaos.list(SERVICE);
      return l.find((t) => t.number === 2)?.state === "exited" ? l : false;
    }, 10000, "copy 2 to exit");
    expect(states.find((t) => t.number === 1)?.state).toBe("running");
  });

  it("starts, stops and restarts every copy", async () => {
    await chaos.start(SERVICE);
    expect((await chaos.list(SERVICE)).every((t) => t.state === "running")).toBe(true);
    await chaos.stop(SERVICE);
    expect((await chaos.list(SERVICE)).every((t) => t.state === "exited")).toBe(true);
    await chaos.restart(SERVICE);
    expect((await chaos.list(SERVICE)).every((t) => t.state === "running")).toBe(true);
  }, 60000);

  it("refuses a service that has no container", async () => {
    await expect(chaos.restart("no-such-service")).rejects.toThrow(/no container/);
  });
});
