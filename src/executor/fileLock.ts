/**
 * A lock file shared by every worker on the same disk: created exclusively
 * with a token of its own, its mtime refreshed while held, removed on release
 * if it still holds that token. A lock not refreshed for `staleAfter` was
 * left by a holder that died, and is taken over.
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
import { randomUUID } from "node:crypto";

const RETRY_EVERY = Duration.millis(200);

const isAlreadyExists = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "AlreadyExists";

export const withFileLock = <A, E, R, E2>(options: {
  readonly path: string;
  readonly staleAfter: Duration.Duration;
  readonly waitAtMost: Duration.Duration;
  readonly onFailure: (reason: string) => E2;
  readonly effect: Effect.Effect<A, E, R>;
}): Effect.Effect<A, E | E2, R | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const token = yield* Effect.sync(randomUUID);
    const ours = `${token}\n`;

    const isStale = Effect.gen(function* () {
      const info = yield* fs.stat(options.path);
      const now = yield* Clock.currentTimeMillis;
      return Option.exists(
        info.mtime,
        (mtime) => now - mtime.getTime() > Duration.toMillis(options.staleAfter),
      );
    });

    // Moved aside rather than removed, so a waiter that judged the same lock
    // stale never removes the fresh lock another waiter made meanwhile.
    const takeOverIfStale = Effect.gen(function* () {
      const stale = yield* fs.readFileString(options.path);
      if (!(yield* isStale)) return;
      const aside = `${options.path}.${token}`;
      yield* fs.rename(options.path, aside);
      if ((yield* fs.readFileString(aside)) === stale) {
        yield* Effect.logWarning(`took over the stale lock ${options.path}`);
      } else {
        yield* fs.link(aside, options.path).pipe(Effect.ignore);
      }
      yield* fs.remove(aside);
    }).pipe(Effect.ignore);

    const release = fs.readFileString(options.path).pipe(
      Effect.flatMap((contents) => (contents === ours ? fs.remove(options.path) : Effect.void)),
      Effect.ignore,
    );

    const create = Effect.acquireRelease(
      fs.writeFileString(options.path, ours, { flag: "wx", mode: 0o600 }),
      () => release,
    ).pipe(
      Effect.catchIf(isAlreadyExists, (error) =>
        takeOverIfStale.pipe(Effect.andThen(Effect.fail(error))),
      ),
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
