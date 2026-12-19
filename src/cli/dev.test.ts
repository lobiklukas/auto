import { assert, describe, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Option,
  Path,
  Queue,
  Ref,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { devLoop, isIgnoredWatchPath, repositoryChanges } from "./dev.ts";

/**
 * Waits until `count` test-clock sleeps are pending, so the next
 * `TestClock.adjust` wakes the debounce timer the loop has registered.
 */
const untilSleeping = (count: number) =>
  TestClock.testClockWith((clock) => {
    const sleeping = () => clock.stateUnsafe().sleeps.length >= count;
    return TestClock.withLive(Effect.sleep("1 millis")).pipe(Effect.repeat({ until: sleeping }));
  });

describe("auto dev", () => {
  it.effect("runs once immediately, then one rerun per debounced burst of changes", () =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<void, Cause.Done>();
      const results = yield* Queue.unbounded<number>();
      const seen = yield* Ref.make<ReadonlyArray<number>>([]);
      const runs = yield* Ref.make(0);
      const loop = yield* devLoop({
        changes: Stream.fromQueue(changes),
        debounce: Duration.millis(60),
        runOnce: () => Ref.updateAndGet(runs, (count) => count + 1),
        onResult: (result) =>
          Ref.update(seen, (all) => [...all, result]).pipe(
            Effect.andThen(Queue.offer(results, result)),
            Effect.asVoid,
          ),
        onDefect: () => Effect.void,
        onChange: () => Effect.void,
      }).pipe(Effect.forkScoped);

      assert.strictEqual(yield* Queue.take(results), 1);
      yield* Queue.offerAll(changes, [undefined, undefined, undefined, undefined]);
      yield* untilSleeping(1);
      yield* TestClock.adjust(Duration.millis(60));
      assert.strictEqual(yield* Queue.take(results), 2);
      yield* TestClock.adjust(Duration.millis(60));
      yield* Effect.yieldNow;
      assert.strictEqual(yield* Queue.size(results), 0);
      yield* Queue.end(changes);
      yield* Fiber.join(loop);
      assert.deepStrictEqual(yield* Ref.get(seen), [1, 2]);
    }).pipe(Effect.scoped),
  );

  it.effect("interrupts a run in flight on a change and starts the next once it has stopped", () =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<void, Cause.Done>();
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const runs = yield* Ref.make(0);
      const firstStarted = yield* Deferred.make<void>();
      const secondFinished = yield* Deferred.make<void>();
      const record = (event: string) => Ref.update(events, (all) => [...all, event]);
      const loop = yield* devLoop({
        changes: Stream.fromQueue(changes),
        debounce: Duration.millis(20),
        runOnce: () =>
          Effect.gen(function* () {
            const run = yield* Ref.updateAndGet(runs, (count) => count + 1);
            yield* record(`start:${run}`);
            if (run === 1) {
              yield* Deferred.succeed(firstStarted, undefined);
              return yield* Effect.never.pipe(Effect.onInterrupt(() => record(`interrupt:${run}`)));
            }
            return run;
          }),
        onResult: (result) =>
          record(`result:${result}`).pipe(
            Effect.andThen(
              result === 2 ? Deferred.succeed(secondFinished, undefined) : Effect.void,
            ),
            Effect.asVoid,
          ),
        onDefect: () => Effect.void,
        onChange: (interrupted) => record(`change:${String(interrupted)}`),
      }).pipe(Effect.forkScoped);

      yield* Deferred.await(firstStarted);
      yield* Queue.offer(changes, undefined);
      yield* untilSleeping(1);
      yield* TestClock.adjust(Duration.millis(20));
      yield* Deferred.await(secondFinished);
      yield* Queue.end(changes);
      yield* Fiber.join(loop);
      assert.deepStrictEqual(yield* Ref.get(events), [
        "start:1",
        "interrupt:1",
        "change:true",
        "start:2",
        "result:2",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("interrupting the loop stops the run in flight", () =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<void, Cause.Done>();
      const started = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const loop = yield* devLoop({
        changes: Stream.fromQueue(changes),
        runOnce: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            return yield* Effect.never;
          }).pipe(
            Effect.onInterrupt(() => Deferred.succeed(stopped, undefined).pipe(Effect.asVoid)),
          ),
        onResult: () => Effect.void,
        onDefect: () => Effect.void,
        onChange: () => Effect.void,
      }).pipe(Effect.forkScoped);

      yield* Deferred.await(started);
      yield* Fiber.interrupt(loop);
      assert.isTrue(yield* Deferred.isDone(stopped));
    }).pipe(Effect.scoped),
  );

  it.effect("reports a defective run and keeps watching", () =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<void, Cause.Done>();
      const defects = yield* Ref.make<ReadonlyArray<string>>([]);
      const defectReported = yield* Deferred.make<void>();
      const results = yield* Queue.unbounded<number>();
      const runs = yield* Ref.make(0);
      const loop = yield* devLoop({
        changes: Stream.fromQueue(changes),
        debounce: Duration.millis(20),
        runOnce: () =>
          Effect.gen(function* () {
            const run = yield* Ref.updateAndGet(runs, (count) => count + 1);
            if (run === 1) return yield* Effect.die(new Error("boom"));
            return run;
          }),
        onResult: (result) => Queue.offer(results, result).pipe(Effect.asVoid),
        onDefect: (message) =>
          Ref.update(defects, (all) => [...all, message]).pipe(
            Effect.andThen(Deferred.succeed(defectReported, undefined)),
            Effect.asVoid,
          ),
        onChange: () => Effect.void,
      }).pipe(Effect.forkScoped);

      yield* Deferred.await(defectReported);
      assert.deepStrictEqual(yield* Ref.get(defects), ["boom"]);
      yield* Queue.offer(changes, undefined);
      yield* untilSleeping(1);
      yield* TestClock.adjust(Duration.millis(20));
      assert.strictEqual(yield* Queue.take(results), 2);
      yield* Queue.end(changes);
      yield* Fiber.join(loop);
    }).pipe(Effect.scoped),
  );

  it.effect("ignores irrelevant watch paths", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const roots = { repoRoot: "/repo", stateRoot: "/state" };
      const ignored = [
        "node_modules/pkg/index.js",
        ".git/HEAD",
        ".auto-state/run_x/result.json",
        ".alchemy/state.json",
        "dist/index.js",
        ".verify/output.json",
        ".auto/workflow.ts~",
        ".auto/workflow.swp",
        "/repo/node_modules/pkg/index.js",
        "/state/run_x/result.json",
        "../outside.txt",
      ];
      for (const changed of ignored) {
        assert.isTrue(isIgnoredWatchPath(path, roots, changed), changed);
      }
      const relevant = [
        ".auto/workflow.ts",
        "src/index.ts",
        "README.md",
        "auto.config.ts",
        "..config.ts",
        "/repo/src/index.ts",
      ];
      for (const changed of relevant) {
        assert.isFalse(isIgnoredWatchPath(path, roots, changed), changed);
      }
    }).pipe(Effect.provide(Path.layer)),
  );

  it.live("watches a repository for relevant writes and ignores ignored paths", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repo = yield* fs.makeTempDirectoryScoped({ prefix: "auto-dev-watch-" });
      // Only ignored folders exist before the watcher starts, so startup events are ignored.
      for (const dir of [".git", "node_modules/pkg", "dist", ".alchemy", ".auto-state/run_x"]) {
        yield* fs.makeDirectory(path.join(repo, dir), { recursive: true });
      }
      const ready = Deferred.makeUnsafe<void>();
      const changes = yield* repositoryChanges(
        { repoRoot: repo, stateRoot: path.join(repo, ".auto-state") },
        { onReady: () => Deferred.doneUnsafe(ready, Effect.void) },
      );
      const signals = yield* Queue.unbounded<string>();
      yield* changes.pipe(
        Stream.runForEach((changed) => Queue.offer(signals, changed).pipe(Effect.asVoid)),
        Effect.forkScoped,
      );
      yield* Deferred.await(ready);

      const ignoredWrites = [
        "node_modules/pkg/index.js",
        ".auto-state/run_x/result.json",
        ".git/HEAD",
        "dist/bundle.js",
        ".alchemy/state.json",
      ];
      for (const file of ignoredWrites) {
        yield* fs.writeFileString(path.join(repo, file), "x");
      }
      const relevant = path.join(repo, "next.ts");
      yield* fs.writeFileString(relevant, "export {};\n");

      // Every ignored write precedes the relevant one, so the first signal must be the relevant
      // path. The same write may report more than once (create + modify events on some
      // platforms), but no signal may come from an ignored path.
      const seen = yield* Queue.take(signals).pipe(Effect.timeoutOption(Duration.seconds(3)));
      if (Option.isNone(seen)) return assert.fail("no watch signal");
      assert.strictEqual(seen.value, relevant);
      const queued = yield* Queue.takeAll(signals).pipe(Effect.timeoutOption(Duration.millis(1)));
      if (Option.isSome(queued)) {
        assert.deepStrictEqual(
          queued.value.filter((changed) => changed !== relevant),
          [],
        );
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("fails with WatchFailed before watching when the repository is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "auto-dev-missing-" });
      const missing = path.join(temp, "nope");
      const error = yield* Effect.flip(repositoryChanges({ repoRoot: missing, stateRoot: temp }));
      assert.strictEqual(error._tag, "WatchFailed");
      assert.include(error.message, `"${missing}"`);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
