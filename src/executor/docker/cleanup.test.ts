import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, HashSet, Ref } from "effect";
import { RunId } from "../../domain/Ids.ts";
import { removeOrphans, removeRunResources } from "./cleanup.ts";
import { dockerFailure, fakeDockerCli } from "./testing.ts";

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
        `c-longer\tauto-${run}x`,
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
        yield* removeRunResources(run).pipe(Effect.provide(docker.layer));
        expect(removals(yield* docker.calls).toSorted()).toEqual([
          "network rm n-app",
          "rm --force --volumes c-run c-app c-db",
          `volume rm --force auto-${run}_data`,
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("removes nothing when the run left nothing", () =>
    Effect.gen(function* () {
      const docker = yield* fakeDockerCli();
      yield* removeRunResources(other).pipe(Effect.provide(docker.layer));
      expect(removals(yield* docker.calls)).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("still removes the volumes and networks when removing the containers fails", () =>
    Effect.gen(function* () {
      const docker = yield* fakeDockerCli({
        answer: (args) => (args[0] === "rm" ? dockerFailure("daemon hiccup") : listings(args)),
      });
      yield* removeRunResources(run).pipe(Effect.provide(docker.layer));
      expect(removals(yield* docker.calls).toSorted()).toEqual([
        "network rm n-app",
        "rm --force --volumes c-run c-app c-db",
        `volume rm --force auto-${run}_data`,
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("removeOrphans", () => {
  it.effect(
    "cleans up the runs of this worker's containers that it does not hold after the listing",
    () =>
      Effect.gen(function* () {
        const docker = yield* fakeDockerCli({ answer: listings });
        const listed = yield* Ref.make(false);
        // Asked after the listing: a run claimed meanwhile (here `other`) is held by then.
        const held = Effect.gen(function* () {
          const calls = yield* docker.calls;
          yield* Ref.set(
            listed,
            calls.some((call) => call.args.includes("label=auto.worker=vm-worker")),
          );
          return HashSet.make(other);
        });
        expect(yield* removeOrphans("vm-worker", held).pipe(Effect.provide(docker.layer))).toEqual([
          run,
        ]);
        expect(yield* Ref.get(listed)).toBe(true);
        expect(removals(yield* docker.calls)).toContain("rm --force --volumes c-run c-app c-db");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("goes on to the next orphan when one cannot be cleaned up", () =>
    Effect.gen(function* () {
      const docker = yield* fakeDockerCli({
        answer: (args) =>
          args.includes(`label=auto.run=${run}`) ? dockerFailure("daemon hiccup") : listings(args),
      });
      expect(
        yield* removeOrphans("vm-worker", Effect.succeed(HashSet.empty<RunId>())).pipe(
          Effect.provide(docker.layer),
        ),
      ).toEqual([run, other]);
      expect(removals(yield* docker.calls)).toContain("rm --force --volumes c-other");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
