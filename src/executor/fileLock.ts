/**
 * A lock file shared by every worker on the same disk: created exclusively,
 * removed on release. A lock older than `staleAfter` was left by a worker that
 * died holding it, and is taken over.
 */
import { Clock, Duration, Effect, FileSystem, Option, Schedule } from "effect";

const RETRY_EVERY = Duration.millis(200);

export const withFileLock = <A, E, R, E2>(options: {
  readonly path: string;
  /** Written into the lock, for whoever finds it held. */
  readonly holder: string;
  readonly staleAfter: Duration.Duration;
  readonly waitAtMost: Duration.Duration;
  readonly onFailure: (reason: string) => E2;
  readonly effect: Effect.Effect<A, E, R>;
}): Effect.Effect<A, E | E2, R | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    const removeIfStale = Effect.gen(function* () {
      const info = yield* fs.stat(options.path);
      const now = yield* Clock.currentTimeMillis;
      const age = Option.match(info.mtime, {
        onNone: () => 0,
        onSome: (mtime) => now - mtime.getTime(),
      });
      if (age > Duration.toMillis(options.staleAfter)) {
        yield* Effect.logWarning(`taking over the stale lock ${options.path}`);
        yield* fs.remove(options.path);
      }
    }).pipe(Effect.ignore);

    const tryAcquire = fs
      .writeFileString(options.path, `${options.holder}\n`, { flag: "wx", mode: 0o600 })
      .pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => removeIfStale.pipe(Effect.as(false)),
        ),
        Effect.mapError((error) => options.onFailure(`lock ${options.path}: ${error.message}`)),
      );

    const acquire = tryAcquire.pipe(
      Effect.repeat({ schedule: Schedule.spaced(RETRY_EVERY), until: (acquired) => acquired }),
      Effect.timeoutOrElse({
        duration: options.waitAtMost,
        orElse: () =>
          Effect.fail(
            options.onFailure(
              `${options.path} is still locked after ${Duration.format(options.waitAtMost)}`,
            ),
          ),
      }),
    );

    return yield* Effect.acquireUseRelease(
      acquire,
      () => options.effect,
      () => fs.remove(options.path).pipe(Effect.ignore),
    );
  });
