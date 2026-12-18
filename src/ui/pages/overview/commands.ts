/** The overview page's Commands: every API call it makes, each answered with an `OverviewMessage`. */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { AutoClient } from "../../../client/AutoClient.ts";
import { AutomationId, RunId } from "../../../domain/Ids.ts";
import { OverviewMessage } from "./OverviewModel.ts";

/** The event "Run now" sends to the hook. */
const MANUAL_EVENT = { name: "auto" };

export class LoadAutomations extends Command.Service<LoadAutomations>()("auto/LoadAutomations", {
  success: OverviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () =>
        client.listAutomations().pipe(
          Effect.match({
            onSuccess: (automations) => OverviewMessage.SucceededLoadAutomations({ automations }),
            onFailure: (error) => OverviewMessage.FailedLoadAutomations({ reason: error.message }),
          }),
        );
    }),
  );
}

export class LoadRuns extends Command.Service<LoadRuns>()("auto/LoadRuns", {
  args: { automationId: Schema.NullOr(AutomationId) },
  success: OverviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ automationId }) =>
        client.listRuns(automationId === null ? {} : { automationId }).pipe(
          Effect.match({
            onSuccess: (runs) => OverviewMessage.SucceededLoadRuns({ automationId, runs }),
            onFailure: (error) => OverviewMessage.FailedLoadRuns({ reason: error.message }),
          }),
        );
    }),
  );
}

export class DeleteAutomation extends Command.Service<DeleteAutomation>()("auto/DeleteAutomation", {
  args: { id: AutomationId },
  success: OverviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.deleteAutomation(id).pipe(
          Effect.match({
            onSuccess: () => OverviewMessage.SucceededDeleteAutomation({ id }),
            onFailure: (error) => OverviewMessage.FailedDeleteAutomation({ reason: error.message }),
          }),
        );
    }),
  );
}

export class TriggerRun extends Command.Service<TriggerRun>()("auto/TriggerRun", {
  args: { automationId: AutomationId },
  success: OverviewMessage,
  group: ["automationId"],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ automationId }) =>
        client.trigger(automationId, { body: JSON.stringify(MANUAL_EVENT) }).pipe(
          Effect.match({
            onSuccess: (response) => OverviewMessage.SucceededTriggerRun({ response }),
            onFailure: (error) => OverviewMessage.FailedTriggerRun({ reason: error.message }),
          }),
        );
    }),
  );
}

/** The run and its log chunks after `after`: the first load of a run and every poll. */
export class LoadRunDetail extends Command.Service<LoadRunDetail>()("auto/LoadRunDetail", {
  args: { id: RunId, after: Schema.Int },
  success: OverviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id, after }) =>
        Effect.all([client.getRun(id), client.getRunLogs(id, after)], {
          concurrency: "unbounded",
        }).pipe(
          Effect.match({
            onSuccess: ([run, logs]) => OverviewMessage.SucceededLoadRunDetail({ run, logs }),
            onFailure: (error) => OverviewMessage.FailedLoadRunDetail({ reason: error.message }),
          }),
        );
    }),
  );
}

export class CancelRun extends Command.Service<CancelRun>()("auto/CancelRun", {
  args: { id: RunId },
  success: OverviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.cancelRun(id).pipe(
          Effect.match({
            onSuccess: (run) => OverviewMessage.SucceededCancelRun({ run }),
            onFailure: (error) => OverviewMessage.FailedCancelRun({ reason: error.message }),
          }),
        );
    }),
  );
}

export class RetryRun extends Command.Service<RetryRun>()("auto/RetryRun", {
  args: { id: RunId },
  success: OverviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.retryRun(id).pipe(
          Effect.match({
            onSuccess: (run) => OverviewMessage.SucceededRetryRun({ run }),
            onFailure: (error) => OverviewMessage.FailedRetryRun({ reason: error.message }),
          }),
        );
    }),
  );
}
