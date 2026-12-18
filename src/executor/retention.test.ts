import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Clock, Duration, Effect, FileSystem, Layer, Option, Queue } from "effect";
import { TestClock } from "effect/testing";
import { Mirrors, MirrorsLive } from "./mirrors.ts";
import { pruneExpiredRuns, renewRunDirs, runRetentionJanitor } from "./retention.ts";
import { ExecutorSettings } from "./settings.ts";
import { gitRepo, sh, testSettings } from "./testing.ts";
import { RunId } from "../domain/Ids.ts";

const OLD = RunId.make("run_0000000000000000000000000a");
const FRESH = RunId.make("run_0000000000000000000000000b");
const HELD = RunId.make("run_0000000000000000000000000c");
const DAY = Duration.toMillis(Duration.days(1));

/** A state root with the dirs of three runs and a worktree of `OLD` in a real mirror; the clock at day 10. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-retention-" });
  const settings = testSettings(root, {
    stateRetention: Duration.days(7),
    janitorInterval: Duration.hours(1),
  });
  const layer = MirrorsLive.pipe(Layer.provideMerge(Layer.succeed(ExecutorSettings, settings)));
  const repo = yield* gitRepo;
  const mirrorDir = yield* Effect.gen(function* () {
    const mirrors = yield* Mirrors;
    yield* mirrors.addWorktree({
      repo: repo.url,
      ref: null,
      dir: `${root}/state/worktrees/${OLD}`,
      token: undefined,
    });
    return mirrors.mirrorDirOf(repo.url);
  }).pipe(Effect.provide(layer));
  for (const run of [OLD, FRESH, HELD]) yield* fs.makeDirectory(`${root}/state/${run}`);
  yield* fs.makeDirectory(`${root}/state/not-a-run`);
  yield* TestClock.setTime(10 * DAY);
  // OLD and HELD were let go on day 1, FRESH on day 9.
  for (const dir of [
    `state/${OLD}`,
    `state/worktrees/${OLD}`,
    `state/${HELD}`,
    "state/not-a-run",
  ]) {
    yield* fs.utimes(`${root}/${dir}`, new Date(DAY), new Date(DAY));
  }
  yield* fs.utimes(`${root}/state/${FRESH}`, new Date(9 * DAY), new Date(9 * DAY));
  return { root, layer, mirrorDir };
});

const worktreeCount = (mirrorDir: string) =>
  sh(mirrorDir, "git worktree list --porcelain | grep -c '^worktree '");

// Real git processes, slow under a loaded test run.
describe("pruneExpiredRuns", { timeout: 30_000 }, () => {
  it.effect(
    "removes the state dirs and worktrees of runs let go longer ago than the retention, unless held",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { root, layer, mirrorDir } = yield* fixture;
        expect(yield* worktreeCount(mirrorDir)).toBe("2");

        const pruned = yield* pruneExpiredRuns(new Set([HELD])).pipe(Effect.provide(layer));
        expect(pruned).toEqual({ states: [OLD], worktrees: [OLD] });
        expect((yield* fs.readDirectory(`${root}/state`)).toSorted()).toEqual(
          [FRESH, HELD, "not-a-run", "worktrees"].toSorted(),
        );
        // git worktree prune dropped the removed worktree's record in the mirror.
        expect(yield* worktreeCount(mirrorDir)).toBe("1");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("counts the retention from the last renewal of a run's dirs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { root, layer } = yield* fixture;
      yield* renewRunDirs(OLD).pipe(Effect.provide(layer));
      yield* TestClock.adjust(Duration.days(6));
      yield* pruneExpiredRuns(new Set()).pipe(Effect.provide(layer));
      expect(yield* fs.exists(`${root}/state/${OLD}`)).toBe(true);
      expect(yield* fs.exists(`${root}/state/worktrees/${OLD}`)).toBe(true);
      yield* TestClock.adjust(Duration.days(2));
      yield* pruneExpiredRuns(new Set()).pipe(Effect.provide(layer));
      expect(yield* fs.exists(`${root}/state/${OLD}`)).toBe(false);
      expect(yield* fs.exists(`${root}/state/worktrees/${OLD}`)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

// Real git processes, slow under a loaded test run.
describe("runRetentionJanitor", { timeout: 30_000 }, () => {
  it.effect(
    "prunes at start and then every janitor interval, asking for the held runs each pass",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { root, layer } = yield* fixture;
        const passes = yield* Queue.unbounded<number>();
        const held = Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) => Queue.offer(passes, now)),
          Effect.as(new Set<string>([FRESH])),
        );
        yield* runRetentionJanitor(held).pipe(Effect.provide(layer), Effect.forkScoped);
        // A pass runs git and file system calls in real time; the clock moves a minute per poll meanwhile.
        const nextPass = TestClock.adjust(Duration.minutes(1)).pipe(
          Effect.andThen(TestClock.withLive(Effect.sleep(Duration.millis(5)))),
          Effect.andThen(Queue.poll(passes)),
          Effect.repeat({ until: Option.isSome }),
          Effect.flatMap(Effect.fromOption),
        );

        const first = yield* Queue.take(passes);
        const second = yield* nextPass;
        expect(second - first).toBeGreaterThanOrEqual(Duration.toMillis(Duration.hours(1)));
        expect(second - first).toBeLessThan(Duration.toMillis(Duration.hours(2)));
        expect(yield* fs.exists(`${root}/state/${OLD}`)).toBe(false);
        expect(yield* fs.exists(`${root}/state/${FRESH}`)).toBe(true);
        const third = yield* nextPass;
        expect(third - second).toBeGreaterThanOrEqual(Duration.toMillis(Duration.hours(1)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
