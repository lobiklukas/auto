import { describe, expect, it } from "@effect/vitest";
import { AutomationId, RunId } from "../../domain/Ids.ts";
import {
  type ContainerSpec,
  cacheMount,
  containerName,
  containerRunArgs,
  socketGroupProbeArgs,
} from "./containerArgs.ts";

const runId = RunId.make("run_0000000000000000000000000a");
const automationId = AutomationId.make("aut_0000000000000000000000000a");

const spec: ContainerSpec = {
  name: containerName(runId, 2),
  image: "oven/bun:1.4.5",
  runId,
  workerId: "vm-worker",
  user: "1000:1000",
  workdir: "/srv/auto/state/checkouts/run_0000000000000000000000000a",
  stateDir: "/srv/auto/state/run_0000000000000000000000000a",
  mirrorDir: "/srv/auto/mirrors/app-0123.git",
  resources: undefined,
  caches: [],
  dockerSocketGid: null,
  envFile: "/tmp/auto-env-x/env",
};

describe("containerRunArgs", () => {
  it("starts an idle, labelled container as the worker's user without new privileges, with the run's dirs at their host paths and the mirror read-only", () => {
    expect(containerRunArgs(spec)).toEqual([
      "run",
      "--detach",
      "--init",
      "--name",
      "auto-run_0000000000000000000000000a-2",
      "--label",
      "auto.run=run_0000000000000000000000000a",
      "--label",
      "auto.worker=vm-worker",
      "--user",
      "1000:1000",
      "--security-opt",
      "no-new-privileges",
      "--add-host=host.docker.internal:host-gateway",
      "--ulimit",
      "core=0",
      "--mount",
      `type=bind,source=${spec.workdir},target=${spec.workdir}`,
      "--mount",
      `type=bind,source=${spec.stateDir},target=${spec.stateDir}`,
      "--mount",
      "type=bind,source=/srv/auto/mirrors/app-0123.git,target=/srv/auto/mirrors/app-0123.git,readonly",
      "--env-file",
      spec.envFile,
      "--workdir",
      spec.workdir,
      "--entrypoint",
      "tail",
      "oven/bun:1.4.5",
      "-f",
      "/dev/null",
    ]);
  });

  it("adds limits, cache volumes and the Docker socket with its group", () => {
    const args = containerRunArgs({
      ...spec,
      user: null,
      mirrorDir: null,
      resources: { cpus: 2, memory: "12g" },
      caches: [{ volume: `auto-cache-${automationId}-yarn`, path: "/home/node/.yarn" }],
      dockerSocketGid: 991,
    }).join(" ");
    expect(args).toContain("--cpus 2 --memory 12g");
    expect(args).toContain(
      `--mount type=volume,source=auto-cache-${automationId}-yarn,target=/home/node/.yarn`,
    );
    expect(args).toContain(
      "--mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock --group-add 991",
    );
    expect(args).not.toContain("--user");
    expect(args).not.toContain("mirrors");
  });
});

describe("cacheMount", () => {
  it("names the automation's volume after the entry's name and mounts it at its path", () => {
    expect(cacheMount(automationId, "yarn:/home/node/.yarn/berry/cache")).toEqual({
      volume: `auto-cache-${automationId}-yarn`,
      path: "/home/node/.yarn/berry/cache",
    });
  });
});

describe("socketGroupProbeArgs", () => {
  it("asks for the socket's group in a labelled, self-removing container of the image", () => {
    expect(socketGroupProbeArgs({ image: "oven/bun:1.4.5", runId, workerId: "vm-worker" })).toEqual(
      [
        "run",
        "--rm",
        "--label",
        "auto.run=run_0000000000000000000000000a",
        "--label",
        "auto.worker=vm-worker",
        "--mount",
        "type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock",
        "--entrypoint",
        "stat",
        "oven/bun:1.4.5",
        "-c",
        "%g",
        "/var/run/docker.sock",
      ],
    );
  });
});
