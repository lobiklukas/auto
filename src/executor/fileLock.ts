/**
 * A lock file shared by every worker on the same disk: created exclusively,
 * its mtime refreshed while held, removed on release if it is still the
 * holder's. A lock not refreshed for `staleAfter` was left by a worker that
 * died holding it, and one of this worker id's earlier processes is dead by
 * definition (worker ids are unique): either is taken over.
 */
import {
  Clock,
  Duration,
  Effect,
  FileSystem,
  Option,
  type PlatformError,
  Schedule,
  Scope,
} from "effect";

const RETRY_EVERY = Duration.millis(200);

/** Who holds a lock: the worker, and the process of it (a token made once per process). */
export type LockHolder = { readonly workerId: string; readonly process: string };

const contentsOf = (holder: LockHolder): string => `${holder.workerId}\n${holder.process}\n`;

const isAlreadyExists = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "AlreadyExists";

export const withFileLock = <A, E, R, E2>(options: {
  readonly path: string;
  readonly holder: LockHolder;
  readonly staleAfter: Duration.Duration;
  readonly waitAtMost: Duration.Duration;
  readonly onFailure: (reason: string) => E2;
  readonly effect: Effect.Effect<A, E, R>;
}): Effect.Effect<A, E | E2, R | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const ours = contentsOf(options.holder);

    const isStale = Effect.gen(function* () {
      const [workerId = "", process = ""] = (yield* fs.readFileString(options.path)).split("\n");
      if (workerId === options.holder.workerId && process !== options.holder.process) return true;
      const info = yield* fs.stat(options.path);
      const now = yield* Clock.currentTimeMillis;
      return Option.match(info.mtime, {
        onNone: () => false,
        onSome: (mtime) => now - mtime.getTime() > Duration.toMillis(options.staleAfter),
      });
    });

    const removeIfStale = isStale.pipe(
      Effect.flatMap((stale) =>
        stale
          ? Effect.logWarning(`taking over the stale lock ${options.path}`).pipe(
              Effect.andThen(fs.remove(options.path)),
            )
          : Effect.void,
      ),
      Effect.ignore,
    );

    const release = fs.readFileString(options.path).pipe(
      Effect.flatMap((contents) => (contents === ours ? fs.remove(options.path) : Effect.void)),
      Effect.ignore,
    );

    // Only the exclusive create is uninterruptible; waiting between attempts is not.
    const create = Effect.acquireRelease(
      fs
        .writeFileString(options.path, ours, { flag: "wx", mode: 0o600 })
        .pipe(
          Effect.catchIf(isAlreadyExists, (error) =>
            removeIfStale.pipe(Effect.andThen(Effect.fail(error))),
          ),
        ),
      () => release,
    );

    const refresh = Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => fs.utimes(options.path, new Date(now), new Date(now))),
      Effect.ignore,
      Effect.repeat(Schedule.spaced(Duration.divideUnsafe(options.staleAfter, 4))),
    );

    const held = create.pipe(
      Effect.retry({ schedule: Schedule.spaced(RETRY_EVERY), while: isAlreadyExists }),
      Effect.mapError((error) => options.onFailure(`lock ${options.path}: ${error.message}`)),
      Effect.timeoutOrElse({
        duration: options.waitAtMost,
        orElse: () =>
          Effect.fail(
            options.onFailure(
              `${options.path} is still locked after ${Duration.format(options.waitAtMost)}`,
            ),
          ),
      }),
      Effect.andThen(Effect.forkScoped(refresh)),
    );

    // `scopedWith`, so the effect's own `Scope`, if it needs one, stays the caller's.
    return yield* Effect.scopedWith((scope) =>
      held.pipe(Scope.provide(scope), Effect.andThen(options.effect)),
    );
  });
