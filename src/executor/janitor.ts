/**
 * The worker's janitor: at start and then every `janitorInterval` it removes
 * the Docker resources of runs this worker no longer holds (a crash, or a
 * cleanup that failed) and prunes expired run dirs. `held` is asked at each
 * pass.
 */
import { Effect, Schedule } from "effect";
import type { RunId } from "../domain/Ids.ts";
import { removeOrphans } from "./docker/cleanup.ts";
import { pruneExpiredRuns } from "./retention.ts";
import { ExecutorSettings, WorkerSettings } from "./settings.ts";

export const runJanitor = Effect.fn("runJanitor")(function* (
  held: Effect.Effect<ReadonlySet<RunId>>,
) {
  const { workerId } = yield* ExecutorSettings;
  const { janitorInterval } = yield* WorkerSettings;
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
  const pass = Effect.andThen(orphans, held.pipe(Effect.flatMap(pruneExpiredRuns)));
  return yield* pass.pipe(Effect.repeat(Schedule.spaced(janitorInterval)));
});
