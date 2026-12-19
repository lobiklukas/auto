/**
 * The newest runs, of one automation or all. While one of them is not
 * finished the list is read again every few seconds, so statuses move on.
 */
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Query } from "effect/ui";
import { AutoClient, AutoClientError } from "../../client/AutoClient.ts";
import { AutomationId } from "../../domain/Ids.ts";
import { isFinished, Run, RunListLimit, RunStatus } from "../../domain/Run.ts";

export const RunsTag = Query.Tag("runs");

export const UNFINISHED_POLL = "2 seconds";

/** How many runs the overview and the runs page read: their window onto the history. */
export const RECENT_RUNS_LIMIT = 200;

/** The longest Refresh shows "Refreshing…" (`Command.afterRefetch`) while the runs are read again. */
export const REFRESH_RUNS_BUDGET = "15 seconds";

const pollWhileUnfinished = (
  result: AsyncResult.AsyncResult<ReadonlyArray<Run>, AutoClientError>,
) =>
  AsyncResult.isSuccess(result) && result.value.some((run) => !isFinished(run.status))
    ? UNFINISHED_POLL
    : undefined;

export class ListRuns extends Query.Service<ListRuns>()("auto/ListRuns", {
  args: { automationId: Schema.NullOr(AutomationId) },
  success: Schema.Array(Run),
  error: AutoClientError,
  staleTime: 0,
  refetchInterval: pollWhileUnfinished,
  tags: [RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ automationId }) => client.listRuns(automationId === null ? {} : { automationId });
    }),
  );
}

/**
 * The newest `limit` runs, of one automation or all, of one status or any.
 * It polls as `ListRuns` does while one of them is not finished.
 */
export class ListRecentRuns extends Query.Service<ListRecentRuns>()("auto/ListRecentRuns", {
  args: {
    automationId: Schema.NullOr(AutomationId),
    status: Schema.NullOr(RunStatus),
    limit: RunListLimit,
  },
  success: Schema.Array(Run),
  error: AutoClientError,
  staleTime: 0,
  refetchInterval: pollWhileUnfinished,
  tags: [RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ automationId, status, limit }) =>
        client.listRuns({
          limit,
          ...(automationId === null ? {} : { automationId }),
          ...(status === null ? {} : { status }),
        });
    }),
  );
}

export class RefreshRuns extends Command.Service<RefreshRuns>()("auto/RefreshRuns", {
  invalidates: () => [RunsTag],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}
