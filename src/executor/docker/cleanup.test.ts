import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { RunId } from "../../domain/Ids.ts";
import { DockerCli } from "./cli.ts";
import { removeOrphans, removeRunResources } from "./cleanup.ts";
import { fakeDockerCli } from "./testing.ts";

const run = RunId.make("run_0000000000000000000000000a");
const other = RunId.make("run_0000000000000000000000000b");

/** Docker with run `a`'s container and two compose projects of it, and one of run `b`. */
const listings = (args: ReadonlyArray<string>) => {
  const command = args.join(" ");
  if (command === `ps --all --quiet --filter label=auto.run=${run}`) {
    return Effect.succeed("c-run\n");
  }
  if (command.startsWith("ps --all --filter label=com.docker.compose.project")) {
    return Effect.succeed(
      [
        `c-app\tauto-${run}`,
        `c-db\tauto-${run}-db`,
        `c-other\tauto-${other}`,
        "c-mine\tmine",
        "",
      ].join("\n"),
    );
  }
  if (command.startsWith("volume ls")) {
    return Effect.succeed(`auto-${run}_data\tauto-${run}\nkeep_data\tauto-${other}\n`);
  }
  if (command.startsWith("network ls")) {
    return Effect.succeed(`n-app\tauto-${run}\nn-other\tauto-${other}\n`);
  }
  if (command.startsWith("ps --all --filter label=auto.worker=vm-worker")) {
    return Effect.succeed(`${run}\n${run}\n${other}\nnot-a-run\n`);
  }
  return undefined;
};

const removals = (calls: ReadonlyArray<{ readonly args: ReadonlyArray<string> }>) =>
  calls.map((call) => call.args.join(" ")).filter((command) => / rm /.test(` ${command} `));

describe("removeRunResources", () => {
  it.effect(
    "removes the run's containers and its compose projects' containers, volumes and networks",
    () =>
      Effect.gen(function* () {
        const docker = yield* fakeDockerCli({ answer: listings });
        yield* removeRunResources(yield* DockerCli.pipe(Effect.provide(docker.layer)), run);
        expect(removals(yield* docker.calls)).toEqual([
          "rm --force --volumes c-run c-app c-db",
          `volume rm --force auto-${run}_data`,
          "network rm n-app",
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("removes nothing when the run left nothing", () =>
    Effect.gen(function* () {
      const docker = yield* fakeDockerCli();
      yield* removeRunResources(yield* DockerCli.pipe(Effect.provide(docker.layer)), other);
      expect(removals(yield* docker.calls)).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("removeOrphans", () => {
  it.effect("cleans up the runs of this worker's containers that it does not hold", () =>
    Effect.gen(function* () {
      const docker = yield* fakeDockerCli({ answer: listings });
      const cli = yield* DockerCli.pipe(Effect.provide(docker.layer));
      expect(yield* removeOrphans(cli, "vm-worker", new Set([other]))).toEqual([run]);
      expect(removals(yield* docker.calls)).toContain("rm --force --volumes c-run c-app c-db");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
