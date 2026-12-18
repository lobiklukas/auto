/**
 * The UI's HTTP client for the same-origin `auto` API. Request bodies are
 * encoded and responses decoded with the domain Schemas; every failure becomes
 * `ApiError`, carrying the API's `{ error }` message for an error status.
 */
import { Context, Duration, Effect, Layer, Schema, SchemaIssue } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { Automation, AutomationInput } from "../domain/Automation.ts";
import { HookResponse } from "../domain/Delivery.ts";
import type { AutomationId, RunId } from "../domain/Ids.ts";
import { Run, RunLogPage } from "../domain/Run.ts";
import { apiPaths } from "../routes.ts";

export class ApiError extends Schema.TaggedError<ApiError>()("auto/ui/ApiError", {
  message: Schema.String,
}) {}

/** The longest one API call may take. */
export const REQUEST_TIMEOUT = Duration.seconds(15);

const formatIssue = SchemaIssue.makeFormatterDefault();
const OkResponse = Schema.Struct({ ok: Schema.Boolean });
const ErrorResponse = Schema.Struct({ error: Schema.String });
const AutomationList = Schema.Array(Automation);
const RunList = Schema.Array(Run);

export interface ApiClientService {
  readonly listAutomations: () => Effect.Effect<ReadonlyArray<Automation>, ApiError>;
  readonly createAutomation: (input: AutomationInput) => Effect.Effect<Automation, ApiError>;
  readonly deleteAutomation: (
    id: AutomationId,
  ) => Effect.Effect<{ readonly ok: boolean }, ApiError>;
  readonly listRuns: (automationId?: AutomationId) => Effect.Effect<ReadonlyArray<Run>, ApiError>;
  readonly getRun: (id: RunId) => Effect.Effect<Run, ApiError>;
  /** Log chunks with `seq > after`. */
  readonly getRunLogs: (id: RunId, after: number) => Effect.Effect<RunLogPage, ApiError>;
  readonly cancelRun: (id: RunId) => Effect.Effect<Run, ApiError>;
  /** A new run with the same event. */
  readonly retryRun: (id: RunId) => Effect.Effect<Run, ApiError>;
  /** Fires the hook: the delivery it recorded and the run it queued, if any. */
  readonly trigger: (
    automationId: AutomationId,
    event: unknown,
  ) => Effect.Effect<HookResponse, ApiError>;
}

/** Fails with the API's `{ error }` message for an error status; with the error's own message otherwise. */
const failWithApiError = (
  error: HttpClientError.HttpClientError | HttpBody.HttpBodyError | Schema.SchemaError,
): Effect.Effect<never, ApiError> => {
  switch (error._tag) {
    case "SchemaError":
      return Effect.fail(new ApiError({ message: `unexpected response: ${error.message}` }));
    case "HttpBodyError":
      return Effect.fail(
        new ApiError({
          message:
            error.reason._tag === "SchemaError"
              ? `invalid request: ${formatIssue(error.reason.issue)}`
              : "the request is not JSON",
        }),
      );
    case "HttpClientError": {
      const reason = error.reason;
      if (reason._tag !== "StatusCodeError") {
        return Effect.fail(new ApiError({ message: error.message }));
      }
      return HttpClientResponse.schemaBodyJson(ErrorResponse)(reason.response).pipe(
        Effect.matchEffect({
          onFailure: () =>
            Effect.fail(
              new ApiError({ message: `request failed with status ${reason.response.status}` }),
            ),
          onSuccess: (body) => Effect.fail(new ApiError({ message: body.error })),
        }),
      );
    }
  }
};

const make = Effect.gen(function* () {
  const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);

  /**
   * Sends the request and decodes its 2xx JSON body with `schema`, within
   * `REQUEST_TIMEOUT`, so a stalled call never stacks under the next poll.
   */
  const send = <A>(
    request: Effect.Effect<HttpClientRequest.HttpClientRequest, HttpBody.HttpBodyError>,
    schema: Schema.ConstraintDecoder<A>,
  ): Effect.Effect<A, ApiError> =>
    request.pipe(
      Effect.flatMap(http.execute),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
      Effect.catch(failWithApiError),
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new ApiError({ message: `no response within ${Duration.format(REQUEST_TIMEOUT)}` }),
          ),
      }),
    );

  const post = <S extends Schema.ConstraintCodec<unknown, unknown, never, never>>(
    path: string,
    bodySchema: S,
    body: S["Type"],
  ) => HttpClientRequest.schemaBodyJson(bodySchema)(HttpClientRequest.post(path), body);

  return ApiClient.of({
    listAutomations: Effect.fn("ApiClient.listAutomations")(() =>
      send(Effect.succeed(HttpClientRequest.get(apiPaths.automations())), AutomationList),
    ),
    createAutomation: Effect.fn("ApiClient.createAutomation")((input) =>
      send(post(apiPaths.automations(), AutomationInput, input), Automation),
    ),
    deleteAutomation: Effect.fn("ApiClient.deleteAutomation")((id) =>
      send(Effect.succeed(HttpClientRequest.delete(apiPaths.automation(id))), OkResponse),
    ),
    listRuns: Effect.fn("ApiClient.listRuns")((automationId) =>
      send(
        Effect.succeed(
          HttpClientRequest.get(apiPaths.runs(automationId === undefined ? {} : { automationId })),
        ),
        RunList,
      ),
    ),
    getRun: Effect.fn("ApiClient.getRun")((id) =>
      send(Effect.succeed(HttpClientRequest.get(apiPaths.run(id))), Run),
    ),
    getRunLogs: Effect.fn("ApiClient.getRunLogs")((id, after) =>
      send(Effect.succeed(HttpClientRequest.get(apiPaths.runLogs(id, { after }))), RunLogPage),
    ),
    cancelRun: Effect.fn("ApiClient.cancelRun")((id) =>
      send(Effect.succeed(HttpClientRequest.post(apiPaths.runCancel(id))), Run),
    ),
    retryRun: Effect.fn("ApiClient.retryRun")((id) =>
      send(Effect.succeed(HttpClientRequest.post(apiPaths.runRetry(id))), Run),
    ),
    trigger: Effect.fn("ApiClient.trigger")((automationId, event) =>
      send(post(apiPaths.hook(automationId), Schema.Unknown, event), HookResponse),
    ),
  });
});

export class ApiClient extends Context.Service<ApiClient, ApiClientService>()("auto/ui/ApiClient") {
  /** Over any `HttpClient`; relative paths resolve against the page's origin in the browser. */
  static readonly layerNoDeps: Layer.Layer<ApiClient, never, HttpClient.HttpClient> = Layer.effect(
    ApiClient,
    make,
  );

  static readonly layer: Layer.Layer<ApiClient> = ApiClient.layerNoDeps.pipe(
    Layer.provide(FetchHttpClient.layer),
  );
}
