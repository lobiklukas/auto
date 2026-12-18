/** The overview page's writes, each answered with an `OverviewMessage`. */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { AutoClient } from "../../../client/AutoClient.ts";
import { AutomationId, RunId } from "../../../domain/Ids.ts";
import { apiPaths } from "../../../routes.ts";
import { AutomationsTag } from "../../automations/ListAutomations.ts";
import { RunsTag } from "../../runs/ListRuns.ts";
import { OverviewMessage } from "./OverviewModel.ts";

/** Its queued runs are cancelled, so the runs are read again too. */
export class DeleteAutomation extends Command.Service<DeleteAutomation>()("auto/DeleteAutomation", {
  args: { id: AutomationId, name: Schema.String },
  success: OverviewMessage,
  invalidates: () => [AutomationsTag, RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id, name }) =>
        client.deleteAutomation(id).pipe(
          Effect.match({
            onSuccess: () => OverviewMessage.SucceededDeleteAutomation({ id, name }),
            onFailure: (error) => OverviewMessage.FailedDeleteAutomation({ reason: error.message }),
          }),
        );
    }),
  );
}

export class CancelRun extends Command.Service<CancelRun>()("auto/CancelRun", {
  args: { id: RunId },
  success: OverviewMessage,
  invalidates: () => [RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.cancelRun(id).pipe(
          Effect.match({
            onSuccess: (run) => OverviewMessage.SucceededCancelRun({ run }),
            onFailure: (error) => OverviewMessage.FailedCancelRun({ id, reason: error.message }),
          }),
        );
    }),
  );
}

export class RetryRun extends Command.Service<RetryRun>()("auto/RetryRun", {
  args: { id: RunId },
  success: OverviewMessage,
  invalidates: () => [RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.retryRun(id).pipe(
          Effect.match({
            onSuccess: (run) => OverviewMessage.SucceededRetryRun({ run }),
            onFailure: (error) => OverviewMessage.FailedRetryRun({ id, reason: error.message }),
          }),
        );
    }),
  );
}

/**
 * Copies an automation's absolute webhook URL (what Sentry asks for), and
 * gives it back to show; the copy starts inside the click, as the clipboard
 * requires.
 */
export const CopyHookUrl = Command.make(
  "auto/CopyHookUrl",
  { args: { automationId: AutomationId } },
  ({ automationId }) =>
    Effect.suspend(() => {
      const url = new URL(apiPaths.hook(automationId), document.baseURI).href;
      return Effect.tryPromise(() => navigator.clipboard.writeText(url)).pipe(
        Effect.match({
          onSuccess: () => OverviewMessage.CopiedHookUrl({ url, copied: true }),
          onFailure: () => OverviewMessage.CopiedHookUrl({ url, copied: false }),
        }),
      );
    }),
);
