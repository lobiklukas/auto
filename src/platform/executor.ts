/** Talks to the executor process over HTTP. */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Executor, ExecutorError, type ExecutorShape } from "../core/executor.ts";
import { WorkflowResult } from "../domain/Run.ts";

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const makeHttpExecutor = (url: string): ExecutorShape => ({
  run: Effect.fn("ExecutorHttp.run")(function* (input) {
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(`${url}/run`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        }),
      catch: (error) => new ExecutorError({ message: `executor unreachable: ${errorText(error)}` }),
    });
    if (!response.ok) {
      return yield* new ExecutorError({ message: `executor answered HTTP ${response.status}` });
    }
    const body = yield* Effect.tryPromise({
      try: async (): Promise<unknown> => await response.json(),
      catch: (error) =>
        new ExecutorError({ message: `executor response unreadable: ${errorText(error)}` }),
    });
    return yield* Schema.decodeUnknownEffect(WorkflowResult)(body).pipe(
      Effect.mapError((issue) => new ExecutorError({ message: issue.message })),
    );
  }),
});

export const httpExecutorLive = (url: string) => Layer.succeed(Executor, makeHttpExecutor(url));
