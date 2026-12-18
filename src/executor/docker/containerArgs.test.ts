import { describe, expect, it } from "@effect/vitest";
import { Result } from "effect";
import { AutomationId, RunId } from "../../domain/Ids.ts";
import {
  type ContainerSpec,
  containerName,
  containerRunArgs,
  parseCacheEntry,
} from "./containerArgs.ts";

const runId = RunId.make("run_0000000000000000000000000a");
const automationId = AutomationId.make("aut_0000000000000000000000000a");

const spec: ContainerSpec = {
  name: containerName(runId, 2),
  image: "oven/bun:1.4.5",
  runId,
  workerId: "vm-worker",
  user: "1000:1000",
  workdir: "/srv/auto/state/worktrees/run_0000000000000000000000000a",
  stateDir: "/srv/auto/state/run_0000000000000000000000000a",
  mirrorDir: "/srv/auto/mirrors/app-0123.git",
  resources: undefined,
  caches: [],
  dockerSocketGid: null,
  envFile: "/srv/auto/state/run_0000000000000000000000000a/.auto-env-2",
};

describe("containerRunArgs", () => {
  it("starts an idle, labelled container as the worker's user with the run's dirs at their host paths", () => {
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
      "--add-host=host.docker.internal:host-gateway",
      "--mount",
      `type=bind,source=${spec.workdir},target=${spec.workdir}`,
      "--mount",
      `type=bind,source=${spec.stateDir},target=${spec.stateDir}`,
      "--mount",
      "type=bind,source=/srv/auto/mirrors/app-0123.git,target=/srv/auto/mirrors/app-0123.git",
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

describe("parseCacheEntry", () => {
  it("names the automation's volume and refuses anything but name:/absolute/path", () => {
    expect(parseCacheEntry(automationId, "yarn:/home/node/.yarn/berry/cache")).toEqual(
      Result.succeed({
        volume: `auto-cache-${automationId}-yarn`,
        path: "/home/node/.yarn/berry/cache",
      }),
    );
    for (const bad of ["yarn", "yarn:relative", ":/x", "../x:/x", "a:/x,readonly", "a:/x:/y"]) {
      expect(Result.isFailure(parseCacheEntry(automationId, bad))).toBe(true);
    }
  });
});
