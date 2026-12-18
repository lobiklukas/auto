import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Duration, Effect, Exit, Fiber, FileSystem, Option } from "effect";
import { TestClock } from "effect/testing";
import { type LockHolder, withFileLock } from "./fileLock.ts";

const ME: LockHolder = { workerId: "vm-worker", process: "this-process" };
const STALE_AFTER = Duration.minutes(2);
/** A plausible wall clock, so lock files written now are not taken for older than the test clock. */
const NOW = Date.UTC(2026, 0, 10);

const lockDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* TestClock.setTime(NOW);
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-lock-" });
  return { fs, path: `${dir}/mirror.lock` };
});

/** A lock file held by `holder`, last refreshed at `at`. */
const heldBy = (fs: FileSystem.FileSystem, path: string, holder: LockHolder, at: number) =>
  fs
    .writeFileString(path, `${holder.workerId}\n${holder.process}\n`)
    .pipe(Effect.andThen(fs.utimes(path, new Date(at), new Date(at))));

const locked = <A, E, R>(path: string, effect: Effect.Effect<A, E, R>) =>
  withFileLock({
    path,
    holder: ME,
    staleAfter: STALE_AFTER,
    waitAtMost: Duration.minutes(30),
    onFailure: (reason) => new Error(reason),
    effect,
  });

/** Lets the retry schedule run: the clock moves on in steps, giving the file system calls real time. */
const advance = (by: Duration.Duration) =>
  Effect.forEach(
    Array.from({ length: 10 }),
    () =>
      TestClock.adjust(Duration.divideUnsafe(by, 10)).pipe(
        Effect.andThen(TestClock.withLive(Effect.sleep(Duration.millis(5)))),
      ),
    { discard: true },
  );

describe("withFileLock", () => {
  it.effect("waits for a live holder, and the wait can be interrupted", () =>
    Effect.gen(function* () {
      const { fs, path } = yield* lockDir;
      yield* heldBy(fs, path, { workerId: "other", process: "p" }, NOW);
      const fiber = yield* locked(path, Effect.void).pipe(Effect.forkScoped);
      yield* advance(Duration.seconds(10));
      expect(fiber.pollUnsafe()).toBeUndefined();
      const exit = yield* Fiber.interrupt(fiber).pipe(Effect.andThen(Fiber.await(fiber)));
      expect(Exit.hasInterrupts(exit)).toBe(true);
      expect(yield* fs.readFileString(path)).toBe("other\np\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("takes over a lock its holder stopped refreshing", () =>
    Effect.gen(function* () {
      const { fs, path } = yield* lockDir;
      yield* heldBy(
        fs,
        path,
        { workerId: "other", process: "p" },
        NOW - Duration.toMillis(STALE_AFTER) - 1,
      );
      const fiber = yield* locked(path, fs.readFileString(path)).pipe(Effect.forkScoped);
      yield* advance(Duration.seconds(1));
      expect(yield* Fiber.join(fiber)).toBe("vm-worker\nthis-process\n");
      expect(yield* fs.exists(path)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("takes over at once a lock of this worker's earlier process", () =>
    Effect.gen(function* () {
      const { fs, path } = yield* lockDir;
      yield* heldBy(fs, path, { workerId: ME.workerId, process: "before-the-restart" }, NOW);
      const fiber = yield* locked(path, Effect.succeed("held")).pipe(Effect.forkScoped);
      yield* advance(Duration.seconds(1));
      expect(yield* Fiber.join(fiber)).toBe("held");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refreshes the lock while held, and on release removes it only if still its own", () =>
    Effect.gen(function* () {
      const { fs, path } = yield* lockDir;
      const inside = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const fiber = yield* locked(
        path,
        Deferred.succeed(inside, undefined).pipe(Effect.andThen(Deferred.await(release))),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(inside);
      yield* advance(Duration.minutes(5));
      const mtime = Option.getOrThrow((yield* fs.stat(path)).mtime).getTime();
      expect(NOW + Duration.toMillis(Duration.minutes(5)) - mtime).toBeLessThanOrEqual(
        Duration.toMillis(STALE_AFTER),
      );

      // Another worker took it over meanwhile (this one looked dead): its lock stays.
      yield* fs.writeFileString(path, "other\np\n");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(fiber);
      expect(yield* fs.readFileString(path)).toBe("other\np\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
