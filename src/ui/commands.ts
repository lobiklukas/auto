/** The root component's Commands: every API call it makes, each answered with an `AppMessage`. */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { AutoClient } from "../client/AutoClient.ts";
import { AutomationInput } from "../domain/Automation.ts";
import { AutomationId, RunId } from "../domain/Ids.ts";
import { AppMessage } from "./AppModel.ts";

/** The event "Run now" sends to the hook. */
const MANUAL_EVENT = { name: "auto" };

export class LoadAutomations extends Command.Service<LoadAutomations>()("auto/LoadAutomations", {
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () =>
        client.listAutomations().pipe(
          Effect.match({
            onSuccess: (automations) => AppMessage.SucceededLoadAutomations({ automations }),
            onFailure: (error) => AppMessage.FailedLoadAutomations({ reason: error.message }),
          }),
        );
    }),
  );
}

export class LoadRuns extends Command.Service<LoadRuns>()("auto/LoadRuns", {
  args: { automationId: Schema.NullOr(AutomationId) },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ automationId }) =>
        client.listRuns(automationId === null ? {} : { automationId }).pipe(
          Effect.match({
            onSuccess: (runs) => AppMessage.SucceededLoadRuns({ automationId, runs }),
            onFailure: (error) => AppMessage.FailedLoadRuns({ reason: error.message }),
          }),
        );
    }),
  );
}

export class CreateAutomation extends Command.Service<CreateAutomation>()("auto/CreateAutomation", {
  args: { input: AutomationInput },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ input }) =>
        client.createAutomation(input).pipe(
          Effect.match({
            onSuccess: (automation) => AppMessage.SucceededCreateAutomation({ automation }),
            onFailure: (error) => AppMessage.FailedCreateAutomation({ reason: error.message }),
          }),
        );
    }),
  );
}

export class DeleteAutomation extends Command.Service<DeleteAutomation>()("auto/DeleteAutomation", {
  args: { id: AutomationId },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.deleteAutomation(id).pipe(
          Effect.match({
            onSuccess: () => AppMessage.SucceededDeleteAutomation({ id }),
            onFailure: (error) => AppMessage.FailedDeleteAutomation({ reason: error.message }),
          }),
        );
    }),
  );
}

export class TriggerRun extends Command.Service<TriggerRun>()("auto/TriggerRun", {
  args: { automationId: AutomationId },
  success: AppMessage,
  group: ["automationId"],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ automationId }) =>
        client.trigger(automationId, { body: JSON.stringify(MANUAL_EVENT) }).pipe(
          Effect.match({
            onSuccess: (response) => AppMessage.SucceededTriggerRun({ response }),
            onFailure: (error) => AppMessage.FailedTriggerRun({ reason: error.message }),
          }),
        );
    }),
  );
}

/** The run and its log chunks after `after`: the first load of a run and every poll. */
export class LoadRunDetail extends Command.Service<LoadRunDetail>()("auto/LoadRunDetail", {
  args: { id: RunId, after: Schema.Int },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id, after }) =>
        Effect.all([client.getRun(id), client.getRunLogs(id, after)], {
          concurrency: "unbounded",
        }).pipe(
          Effect.match({
            onSuccess: ([run, logs]) => AppMessage.SucceededLoadRunDetail({ run, logs }),
            onFailure: (error) => AppMessage.FailedLoadRunDetail({ reason: error.message }),
          }),
        );
    }),
  );
}

export class CancelRun extends Command.Service<CancelRun>()("auto/CancelRun", {
  args: { id: RunId },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.cancelRun(id).pipe(
          Effect.match({
            onSuccess: (run) => AppMessage.SucceededCancelRun({ run }),
            onFailure: (error) => AppMessage.FailedCancelRun({ reason: error.message }),
          }),
        );
    }),
  );
}

export class RetryRun extends Command.Service<RetryRun>()("auto/RetryRun", {
  args: { id: RunId },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.retryRun(id).pipe(
          Effect.match({
            onSuccess: (run) => AppMessage.SucceededRetryRun({ run }),
            onFailure: (error) => AppMessage.FailedRetryRun({ reason: error.message }),
          }),
        );
    }),
  );
}
