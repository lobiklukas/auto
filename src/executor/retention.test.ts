import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, FileSystem, HashSet, Layer } from "effect";
import { TestClock } from "effect/testing";
import { RunId } from "../domain/Ids.ts";
import { pruneExpiredRuns, renewRunDirs } from "./retention.ts";
import { ExecutorSettings } from "./settings.ts";
import { testSettings, testWorkerSettings } from "./testing.ts";

const OLD = RunId.make("run_0000000000000000000000000a");
const FRESH = RunId.make("run_0000000000000000000000000b");
const HELD = RunId.make("run_0000000000000000000000000c");
const DAY = Duration.toMillis(Duration.days(1));

/** The dirs of three runs under a state root, and the clock at day 10: OLD and HELD let go on day 1, FRESH on day 9. */
const retentionFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-retention-" });
  const settings = testSettings(root);
  const dirsOf = (run: RunId) => [
    `${root}/state/${run}`,
    `${root}/state/checkouts/${run}`,
    `${root}/state/configs/${run}`,
  ];
  for (const run of [OLD, FRESH, HELD]) {
    for (const dir of dirsOf(run)) yield* fs.makeDirectory(dir, { recursive: true });
  }
  yield* fs.makeDirectory(`${root}/state/not-a-run`);
  // A checkout a crash left half-made.
  yield* fs.makeDirectory(`${root}/state/checkouts/${OLD}.partial`);
  yield* TestClock.setTime(10 * DAY);
  for (const dir of [
    ...dirsOf(OLD),
    ...dirsOf(HELD),
    `${root}/state/checkouts/${OLD}.partial`,
    `${root}/state/not-a-run`,
  ]) {
    yield* fs.utimes(dir, new Date(DAY), new Date(DAY));
  }
  for (const dir of dirsOf(FRESH)) yield* fs.utimes(dir, new Date(9 * DAY), new Date(9 * DAY));
  return {
    root,
    layer: Layer.merge(
      Layer.succeed(ExecutorSettings, settings),
      testWorkerSettings({ stateRetention: Duration.days(7) }),
    ),
    OLD,
    FRESH,
    HELD,
  };
});

describe("pruneExpiredRuns", () => {
  it.effect(
    "removes the state dirs, checkouts and configs of runs let go longer ago than the retention, unless held",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { root, layer } = yield* retentionFixture;

        const pruned = yield* pruneExpiredRuns(HashSet.make(HELD)).pipe(Effect.provide(layer));
        expect(pruned).toEqual({
          states: [OLD],
          checkouts: expect.arrayContaining([OLD, `${OLD}.partial`]),
          configs: [OLD],
        });
        expect((yield* fs.readDirectory(`${root}/state`)).toSorted()).toEqual(
          [FRESH, HELD, "checkouts", "configs", "not-a-run"].toSorted(),
        );
        expect((yield* fs.readDirectory(`${root}/state/checkouts`)).toSorted()).toEqual(
          [FRESH, HELD].toSorted(),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("counts the retention from the last renewal of a run's dirs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { root, layer } = yield* retentionFixture;
      yield* renewRunDirs(OLD).pipe(Effect.provide(layer));
      yield* TestClock.adjust(Duration.days(6));
      yield* pruneExpiredRuns(HashSet.empty<RunId>()).pipe(Effect.provide(layer));
      expect(yield* fs.exists(`${root}/state/${OLD}`)).toBe(true);
      expect(yield* fs.exists(`${root}/state/checkouts/${OLD}`)).toBe(true);
      expect(yield* fs.exists(`${root}/state/configs/${OLD}`)).toBe(true);
      yield* TestClock.adjust(Duration.days(2));
      yield* pruneExpiredRuns(HashSet.empty<RunId>()).pipe(Effect.provide(layer));
      expect(yield* fs.exists(`${root}/state/${OLD}`)).toBe(false);
      expect(yield* fs.exists(`${root}/state/checkouts/${OLD}`)).toBe(false);
      expect(yield* fs.exists(`${root}/state/configs/${OLD}`)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
