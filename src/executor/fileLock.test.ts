import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Clock, Deferred, Duration, Effect, Exit, Fiber, FileSystem, Option } from "effect";
import { TestClock } from "effect/testing";
import { withFileLock } from "./fileLock.ts";

const STALE_AFTER = Duration.minutes(2);
/** A plausible wall clock, so lock files written now are not taken for older than the test clock. */
const NOW = Date.UTC(2026, 0, 10);

const lockDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* TestClock.setTime(NOW);
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-lock-" });
  return { fs, dir, path: `${dir}/mirror.lock` };
});

/** A lock file another holder made, last refreshed at `at`. */
const heldElsewhere = (fs: FileSystem.FileSystem, path: string, at: number) =>
  fs
    .writeFileString(path, "elsewhere\n")
    .pipe(Effect.andThen(fs.utimes(path, new Date(at), new Date(at))));

const WAIT_AT_MOST = Duration.minutes(30);

const locked = <A, E, R>(path: string, effect: Effect.Effect<A, E, R>) =>
  withFileLock({
    path,
    staleAfter: STALE_AFTER,
    waitAtMost: WAIT_AT_MOST,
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
      yield* heldElsewhere(fs, path, NOW);
      const fiber = yield* locked(path, Effect.void).pipe(Effect.forkScoped);
      yield* advance(Duration.seconds(10));
      expect(fiber.pollUnsafe()).toBeUndefined();
      const exit = yield* Fiber.interrupt(fiber).pipe(Effect.andThen(Fiber.await(fiber)));
      expect(Exit.hasInterrupts(exit)).toBe(true);
      expect(yield* fs.readFileString(path)).toBe("elsewhere\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("takes over a lock its holder stopped refreshing", () =>
    Effect.gen(function* () {
      const { fs, dir, path } = yield* lockDir;
      yield* heldElsewhere(fs, path, NOW - Duration.toMillis(STALE_AFTER) - 1);
      const fiber = yield* locked(path, fs.readFileString(path)).pipe(Effect.forkScoped);
      yield* advance(Duration.seconds(1));
      expect(yield* Fiber.join(fiber)).not.toBe("elsewhere\n");
      expect(yield* fs.exists(path)).toBe(false);
      expect(yield* fs.readDirectory(dir)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("gives up on a live holder after waitAtMost", () =>
    Effect.gen(function* () {
      const { fs, path } = yield* lockDir;
      yield* heldElsewhere(fs, path, NOW);
      const fiber = yield* locked(path, Effect.void).pipe(Effect.flip, Effect.forkScoped);
      // The holder keeps refreshing its lock.
      yield* Effect.forEach(
        Array.from({ length: 31 }),
        () =>
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) => fs.utimes(path, new Date(now), new Date(now))),
            Effect.andThen(advance(Duration.minutes(1))),
          ),
        { discard: true },
      );
      expect((yield* Fiber.join(fiber)).message).toBe(
        `${path} is still locked after ${Duration.format(WAIT_AT_MOST)}`,
      );
      expect(yield* fs.readFileString(path)).toBe("elsewhere\n");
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
      yield* fs.writeFileString(path, "elsewhere\n");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(fiber);
      expect(yield* fs.readFileString(path)).toBe("elsewhere\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
