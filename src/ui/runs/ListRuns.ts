/**
 * The newest runs, of one automation or all. While one of them is not
 * finished the list is read again every few seconds, so statuses move on.
 */
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Query } from "effect/ui";
import { AutoClient, AutoClientError } from "../../client/AutoClient.ts";
import { AutomationId } from "../../domain/Ids.ts";
import { isFinished, Run } from "../../domain/Run.ts";

export const RunsTag = Query.Tag("runs");

export const UNFINISHED_POLL = "2 seconds";

export class ListRuns extends Query.Service<ListRuns>()("auto/ListRuns", {
  args: { automationId: Schema.NullOr(AutomationId) },
  success: Schema.Array(Run),
  error: AutoClientError,
  staleTime: 0,
  refetchInterval: (result) =>
    AsyncResult.isSuccess(result) && result.value.some((run) => !isFinished(run.status))
      ? UNFINISHED_POLL
      : undefined,
  tags: [RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ automationId }) => client.listRuns(automationId === null ? {} : { automationId });
    }),
  );
}

export class RefreshRuns extends Command.Service<RefreshRuns>()("auto/RefreshRuns", {
  invalidates: () => [RunsTag],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}
