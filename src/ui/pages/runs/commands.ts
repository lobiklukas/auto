/** The run page's writes, each answered with a `RunMessage`. */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { AutoClient } from "../../../client/AutoClient.ts";
import { RunId } from "../../../domain/Ids.ts";
import { RunsTag } from "../../runs/ListRuns.ts";
import { RunMessage } from "./RunModel.ts";

export class CancelRun extends Command.Service<CancelRun>()("auto/CancelRun", {
  args: { id: RunId },
  success: RunMessage,
  invalidates: () => [RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.cancelRun(id).pipe(
          Effect.match({
            onSuccess: (run) => RunMessage.SucceededCancel({ run }),
            onFailure: (error) => RunMessage.FailedCancel({ reason: error.message }),
          }),
        );
    }),
  );
}

/** A new run with the same event. */
export class RetryRun extends Command.Service<RetryRun>()("auto/RetryRun", {
  args: { id: RunId },
  success: RunMessage,
  invalidates: () => [RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.retryRun(id).pipe(
          Effect.match({
            onSuccess: (run) => RunMessage.SucceededRetry({ run }),
            onFailure: (error) => RunMessage.FailedRetry({ reason: error.message }),
          }),
        );
    }),
  );
}

/**
 * Writes `text` to the clipboard; true when the browser took it. The write
 * starts inside the click, as the clipboard requires.
 */
export const CopyText = Command.make(
  "auto/CopyText",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
      Effect.match({ onSuccess: () => true, onFailure: () => false }),
    ),
);
