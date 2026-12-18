/**
 * The worker's janitor: at start and then every `janitorInterval` it removes
 * the Docker resources of runs this worker no longer holds (a crash, or a
 * cleanup that failed) and prunes expired run dirs. `held` is asked at each
 * pass. A worker without the docker CLI only prunes.
 */
import { Effect, type HashSet, Schedule } from "effect";
import type { RunId } from "../domain/Ids.ts";
import { DockerCli } from "./docker/cli.ts";
import { removeOrphans } from "./docker/cleanup.ts";
import { pruneExpiredRuns } from "./retention.ts";
import { ExecutorSettings, WorkerSettings } from "./settings.ts";

export const runJanitor = Effect.fn("runJanitor")(function* (
  held: Effect.Effect<HashSet.HashSet<RunId>>,
) {
  const { workerId } = yield* ExecutorSettings;
  const { janitorInterval } = yield* WorkerSettings;
  const docker = yield* DockerCli;
  const hasDocker = yield* docker.installed;
  if (!hasDocker)
    yield* Effect.log("no docker CLI on this worker: the janitor only prunes run dirs");
  const orphans = removeOrphans(workerId, held).pipe(
    Effect.tap((removed) =>
      removed.length === 0
        ? Effect.void
        : Effect.log(
            `removed the containers of ${removed.length} runs this worker no longer holds`,
          ),
    ),
    Effect.catch((error) =>
      Effect.logWarning(`could not look for orphaned containers: ${error.message}`),
    ),
  );
  const pass = Effect.andThen(
    hasDocker ? orphans : Effect.void,
    held.pipe(Effect.flatMap(pruneExpiredRuns)),
  ).pipe(Effect.catchDefect((defect) => Effect.logError("a janitor pass failed", defect)));
  return yield* pass.pipe(Effect.repeat(Schedule.spaced(janitorInterval)));
});
