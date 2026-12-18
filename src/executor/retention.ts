/**
 * A run's state dir and worktree outlive the run by `stateRetention`, counted
 * from their modification time: the worker renews both when an attempt starts
 * and when it lets go of the run. Expired ones of runs the worker does not
 * hold are pruned, and `git worktree prune` drops their records in the
 * mirrors.
 */
import { Clock, Duration, Effect, FileSystem, Option, Path, Schedule, Schema } from "effect";
import { RunId } from "../domain/Ids.ts";
import { Mirrors } from "./mirrors.ts";
import { runStateDir, runWorktreeDir, WORKTREES_DIR } from "./runDirs.ts";
import { ExecutorSettings } from "./settings.ts";

const isRunId = Schema.is(RunId);

/** Sets the mtime of the run's dirs (those that exist) to now. */
export const renewRunDirs = Effect.fn("renewRunDirs")(function* (runId: RunId) {
  const settings = yield* ExecutorSettings;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const now = yield* Clock.currentTimeMillis;
  yield* Effect.forEach(
    [runStateDir(path, settings.stateRoot, runId), runWorktreeDir(path, settings.stateRoot, runId)],
    (dir) => fs.utimes(dir, new Date(now), new Date(now)).pipe(Effect.ignore),
    { discard: true },
  );
});

/** Removes the expired run dirs under `root` whose run is not `held`; answers the removed ids. */
const pruneIn = Effect.fn("pruneIn")(function* (
  root: string,
  cutoff: number,
  held: ReadonlySet<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs
    .readDirectory(root)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const pruned: Array<string> = [];
  for (const name of names) {
    if (!isRunId(name) || held.has(name)) continue;
    const dir = path.join(root, name);
    const modified = yield* fs.stat(dir).pipe(
      Effect.map((info) => Option.map(info.mtime, (mtime) => mtime.getTime())),
      Effect.orElseSucceed(() => Option.none<number>()),
    );
    if (Option.isNone(modified) || modified.value >= cutoff) continue;
    yield* fs.remove(dir, { recursive: true }).pipe(
      Effect.andThen(Effect.sync(() => pruned.push(name))),
      Effect.catch((error) => Effect.logWarning(`could not prune ${dir}: ${error.message}`)),
    );
  }
  return pruned;
});

export const pruneExpiredRuns = Effect.fn("pruneExpiredRuns")(function* (
  held: ReadonlySet<string>,
) {
  const settings = yield* ExecutorSettings;
  const path = yield* Path.Path;
  const mirrors = yield* Mirrors;
  const cutoff = (yield* Clock.currentTimeMillis) - Duration.toMillis(settings.stateRetention);
  const states = yield* pruneIn(settings.stateRoot, cutoff, held);
  const worktrees = yield* pruneIn(path.join(settings.stateRoot, WORKTREES_DIR), cutoff, held);
  yield* mirrors.pruneWorktrees;
  if (states.length + worktrees.length > 0) {
    yield* Effect.log(
      `pruned the state dirs of ${states.length} and the worktrees of ${worktrees.length} expired runs`,
    );
  }
  return { states, worktrees };
});

/** Prunes now and then every `janitorInterval`, sparing the runs `held` answers at each pass. */
export const runRetentionJanitor = Effect.fn("runRetentionJanitor")(function* (
  held: Effect.Effect<ReadonlySet<string>>,
) {
  const settings = yield* ExecutorSettings;
  return yield* held.pipe(
    Effect.flatMap(pruneExpiredRuns),
    Effect.repeat(Schedule.spaced(settings.janitorInterval)),
  );
});
