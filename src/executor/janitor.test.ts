import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  Clock,
  Duration,
  Effect,
  FileSystem,
  HashSet,
  Layer,
  Option,
  Queue,
  Schedule,
} from "effect";
import { TestClock } from "effect/testing";
import { RunId } from "../domain/Ids.ts";
import { fakeDockerCli } from "./docker/testing.ts";
import { runJanitor } from "./janitor.ts";
import { fakeKubectl, idleKubectl } from "./kube/testing.ts";
import { ExecutorSettings } from "./settings.ts";
import { testSettings, testWorkerSettings } from "./testing.ts";

const OLD = RunId.make("run_0000000000000000000000000a");
const HELD = RunId.make("run_0000000000000000000000000c");
const DAY = Duration.toMillis(Duration.days(1));

describe("runJanitor", () => {
  it.effect(
    "removes the containers of runs the worker no longer holds and prunes expired run dirs, at start and every interval",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-janitor-" });
        for (const run of [OLD, HELD]) {
          yield* fs.makeDirectory(`${root}/state/${run}`, { recursive: true });
          yield* fs.utimes(`${root}/state/${run}`, new Date(DAY), new Date(DAY));
        }
        yield* TestClock.setTime(10 * DAY);
        const docker = yield* fakeDockerCli({
          answer: (args) => {
            const command = args.join(" ");
            if (command.startsWith("ps --all --filter label=auto.worker=worker-test")) {
              return Effect.succeed(`${OLD}\n${HELD}\n`);
            }
            return command === `ps --all --quiet --filter label=auto.run=${OLD}`
              ? Effect.succeed("c-old\n")
              : undefined;
          },
        });
        const passes = yield* Queue.unbounded<number>();
        const held = Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) => Queue.offer(passes, now)),
          Effect.as(HashSet.make(HELD)),
        );
        yield* runJanitor(held).pipe(
          Effect.provide(
            Layer.mergeAll(
              docker.layer,
              idleKubectl,
              Layer.succeed(ExecutorSettings, testSettings(root)),
              testWorkerSettings(),
            ),
          ),
          Effect.forkScoped,
        );
        // A pass makes real file system calls; the clock moves a minute per poll meanwhile.
        const nextPass = TestClock.adjust(Duration.minutes(1)).pipe(
          Effect.andThen(TestClock.withLive(Effect.sleep(Duration.millis(5)))),
          Effect.andThen(Queue.poll(passes)),
          Effect.repeat({ until: Option.isSome }),
          Effect.flatMap(Effect.fromOption),
        );

        // Each pass asks for the held runs twice: for the orphans, then for the dirs.
        const first = yield* Queue.take(passes);
        yield* Queue.take(passes);
        const removals = (yield* docker.calls)
          .map((call) => call.args.join(" "))
          .filter((command) => command.startsWith("rm "));
        expect(removals).toEqual(["rm --force --volumes c-old"]);
        const second = yield* nextPass;
        expect(second - first).toBeGreaterThanOrEqual(Duration.toMillis(Duration.hours(1)));
        expect(second - first).toBeLessThan(Duration.toMillis(Duration.hours(2)));
        expect(yield* fs.exists(`${root}/state/${OLD}`)).toBe(false);
        expect(yield* fs.exists(`${root}/state/${HELD}`)).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("only prunes run dirs on a worker without the docker CLI", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-janitor-" });
      yield* fs.makeDirectory(`${root}/state/${OLD}`, { recursive: true });
      yield* fs.utimes(`${root}/state/${OLD}`, new Date(DAY), new Date(DAY));
      yield* TestClock.setTime(10 * DAY);
      const docker = yield* fakeDockerCli({ installed: false });
      const passes = yield* Queue.unbounded<void>();
      yield* runJanitor(
        Queue.offer(passes, undefined).pipe(Effect.as(HashSet.empty<RunId>())),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            docker.layer,
            idleKubectl,
            Layer.succeed(ExecutorSettings, testSettings(root)),
            testWorkerSettings(),
          ),
        ),
        Effect.forkScoped,
      );
      yield* Queue.take(passes);
      yield* TestClock.withLive(
        fs
          .exists(`${root}/state/${OLD}`)
          .pipe(
            Effect.repeat({ schedule: Schedule.spaced("10 millis"), until: (exists) => !exists }),
            Effect.timeout("5 seconds"),
          ),
      );
      expect(yield* docker.calls).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("deletes the sandbox pods of runs the worker no longer holds", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-janitor-" });
      const pod = (run: string) => ({ metadata: { labels: { "auto.run": run } } });
      const kubectl = yield* fakeKubectl({
        answer: (call) =>
          call.args.includes("get")
            ? Effect.succeed(JSON.stringify({ items: [pod(OLD), pod(HELD), pod(OLD)] }))
            : undefined,
      });
      const passes = yield* Queue.unbounded<void>();
      yield* runJanitor(Queue.offer(passes, undefined).pipe(Effect.as(HashSet.make(HELD)))).pipe(
        Effect.provide(
          Layer.mergeAll(
            (yield* fakeDockerCli({ installed: false })).layer,
            kubectl.layer,
            Layer.succeed(
              ExecutorSettings,
              testSettings(root, {
                sandbox: {
                  namespace: "auto-sandbox",
                  context: null,
                  runtimeClass: "gvisor",
                  startTimeout: Duration.minutes(1),
                  cpu: "1",
                  memory: "2Gi",
                  disk: "10Gi",
                  kubectlTimeout: Duration.seconds(10),
                  copyTimeout: Duration.seconds(10),
                },
              }),
            ),
            testWorkerSettings(),
          ),
        ),
        Effect.forkScoped,
      );
      yield* Queue.take(passes);
      yield* Queue.take(passes);
      expect((yield* kubectl.calls).map((call) => call.args.join(" "))).toEqual([
        "--namespace auto-sandbox get pods --selector auto.worker=worker-test --output json",
        `--namespace auto-sandbox delete pod --selector auto.run=${OLD} --ignore-not-found --wait=false`,
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
