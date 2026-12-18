/**
 * One run and its logs as they come: the run and the chunks after the last
 * one read, every second, until the run is finished and its last chunk read.
 */
import { Effect, Schedule, Schema, Stream } from "effect";
import { Query } from "effect/ui";
import {
  AutoClient,
  AutoClientError,
  type AutoClientService,
  isTransient,
} from "../../client/AutoClient.ts";
import { RunId } from "../../domain/Ids.ts";
import { isFinished, Run, RunLogChunk } from "../../domain/Run.ts";

export const FOLLOW_INTERVAL = "1 second";

export const FollowedRun = Schema.Struct({
  run: Run,
  logs: Schema.Array(RunLogChunk),
  /** The run is finished and every chunk is read: nothing more will come. */
  done: Schema.Boolean,
});
export type FollowedRun = typeof FollowedRun.Type;

/** The polls of one run; a passing outage keeps the last value showing while it tries again. */
export const followRun = (
  client: Pick<AutoClientService, "getRun" | "getRunLogs">,
  id: RunId,
): Stream.Stream<FollowedRun, AutoClientError> => {
  const read = (previous: FollowedRun | null) => {
    const cursor = previous?.logs.at(-1)?.seq ?? 0;
    return Effect.all([client.getRun(id), client.getRunLogs(id, cursor)], {
      concurrency: "unbounded",
    }).pipe(
      Effect.tapError((error) => (isTransient(error) ? Query.reconnecting : Effect.void)),
      Effect.retry({ while: isTransient, schedule: Schedule.spaced(FOLLOW_INTERVAL) }),
      Effect.map(([run, page]): FollowedRun => ({
        run,
        logs: [...(previous?.logs ?? []), ...page.chunks.filter((chunk) => chunk.seq > cursor)],
        done: isFinished(run.status) && page.done,
      })),
    );
  };
  return Stream.unfold(null, (previous: FollowedRun | null) =>
    previous === null
      ? Effect.map(read(null), (next) => [next, next] as const)
      : previous.done
        ? Effect.succeed(undefined)
        : Effect.sleep(FOLLOW_INTERVAL).pipe(
            Effect.andThen(read(previous)),
            Effect.map((next) => [next, next] as const),
          ),
  );
};

export class FollowRun extends Query.StreamService<FollowRun>()("auto/FollowRun", {
  args: { id: RunId },
  success: FollowedRun,
  error: AutoClientError,
  // Polling stops as soon as nothing shows the run.
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) => followRun(client, id);
    }),
  );
}
