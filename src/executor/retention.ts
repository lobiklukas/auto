/**
 * A run's dirs (state, checkout, loaded config) outlive the run by
 * `stateRetention`, counted from their modification time: the worker renews
 * them when an attempt starts and when it lets go of the run. Expired ones of
 * runs the worker does not hold are pruned.
 */
import { Clock, Duration, Effect, FileSystem, HashSet, Option, Path, Schema } from "effect";
import { RunId } from "../domain/Ids.ts";
import { CHECKOUTS_DIR, CONFIGS_DIR, runDirs, runOfDirName } from "./runDirs.ts";
import { ExecutorSettings, WorkerSettings } from "./settings.ts";

const isRunId = Schema.is(RunId);

/** Sets the mtime of the run's dirs (those that exist) to now. */
export const renewRunDirs = Effect.fn("renewRunDirs")(function* (runId: RunId) {
  const settings = yield* ExecutorSettings;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const now = new Date(yield* Clock.currentTimeMillis);
  yield* Effect.forEach(
    runDirs(path, settings.stateRoot, runId),
    (dir) => fs.utimes(dir, now, now).pipe(Effect.ignore),
    { discard: true },
  );
});

/** Removes the expired run dirs under `root` whose run is not `held`; answers the removed names. */
const pruneIn = Effect.fn("pruneIn")(function* (
  root: string,
  cutoff: number,
  held: HashSet.HashSet<RunId>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs
    .readDirectory(root)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const expired = yield* Effect.filter(
    names.filter((name) => {
      const runId = runOfDirName(name);
      return isRunId(runId) && !HashSet.has(held, runId);
    }),
    (name) =>
      fs.stat(path.join(root, name)).pipe(
        Effect.map((info) => Option.exists(info.mtime, (mtime) => mtime.getTime() < cutoff)),
        Effect.orElseSucceed(() => false),
      ),
  );
  return yield* Effect.filter(expired, (name) =>
    fs.remove(path.join(root, name), { recursive: true }).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning(`could not prune ${path.join(root, name)}: ${error.message}`).pipe(
          Effect.as(false),
        ),
      ),
    ),
  );
});

export const pruneExpiredRuns = Effect.fn("pruneExpiredRuns")(function* (
  held: HashSet.HashSet<RunId>,
) {
  const settings = yield* ExecutorSettings;
  const path = yield* Path.Path;
  const { stateRetention } = yield* WorkerSettings;
  const cutoff = (yield* Clock.currentTimeMillis) - Duration.toMillis(stateRetention);
  const states = yield* pruneIn(settings.stateRoot, cutoff, held);
  const checkouts = yield* pruneIn(path.join(settings.stateRoot, CHECKOUTS_DIR), cutoff, held);
  const configs = yield* pruneIn(path.join(settings.stateRoot, CONFIGS_DIR), cutoff, held);
  if (states.length + checkouts.length + configs.length > 0) {
    yield* Effect.log(
      `pruned the state dirs of ${states.length}, the checkouts of ${checkouts.length} and the configs of ${configs.length} expired runs`,
    );
  }
  return { states, checkouts, configs };
});
