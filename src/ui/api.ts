/**
 * The UI's HTTP client for the same-origin `auto` API. Every method decodes
 * its response with the domain Schema and turns any failure into `ApiError`.
 */
import { Context, Effect, Layer, Schema } from "effect";
import { Automation, type AutomationInput } from "../domain/Automation.ts";
import { HookResponse } from "../domain/Delivery.ts";
import type { AutomationId, RunId } from "../domain/Ids.ts";
import { Run, RunLogPage } from "../domain/Run.ts";
import { apiPaths } from "../routes.ts";

export class ApiError extends Schema.TaggedError<ApiError>()("auto/ui/ApiError", {
  message: Schema.String,
}) {}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const OkResponse = Schema.Struct({ ok: Schema.Boolean });
const ErrorResponse = Schema.Struct({ error: Schema.String });

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const readBody = (response: Response): Effect.Effect<unknown, ApiError> =>
  Effect.tryPromise({
    try: async () => {
      const text = await response.text();
      if (text.trim() === "") return undefined;
      const parsed: unknown = JSON.parse(text);
      return parsed;
    },
    catch: (cause) =>
      new ApiError({ message: `could not read the response: ${errorMessage(cause)}` }),
  });

const decodeJson = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  response: Response,
): Effect.Effect<S["Type"], ApiError> =>
  Effect.gen(function* () {
    const body = yield* readBody(response);
    if (!response.ok) {
      const decoded = Schema.decodeUnknownOption(ErrorResponse)(body);
      const message =
        decoded._tag === "Some"
          ? decoded.value.error
          : `request failed with status ${response.status}`;
      return yield* new ApiError({ message });
    }
    return yield* Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.mapError(
        (issue) => new ApiError({ message: `unexpected response: ${issue.message}` }),
      ),
    );
  });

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

export class ApiClient extends Context.Service<ApiClient, ApiClientService>()("auto/ui/ApiClient") {
  static readonly layerWithFetch = (fetchFn: FetchLike): Layer.Layer<ApiClient> => {
    const request = (path: string, init?: RequestInit): Effect.Effect<Response, ApiError> =>
      Effect.tryPromise({
        try: () => fetchFn(path, init),
        catch: (cause) => new ApiError({ message: errorMessage(cause) }),
      });

    const jsonInit = (method: string, body: unknown): RequestInit => ({
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    const client = ApiClient.of({
      listAutomations: () =>
        request(apiPaths.automations()).pipe(
          Effect.flatMap((response) => decodeJson(Schema.Array(Automation), response)),
        ),
      createAutomation: (input) =>
        request(apiPaths.automations(), jsonInit("POST", input)).pipe(
          Effect.flatMap((response) => decodeJson(Automation, response)),
        ),
      deleteAutomation: (id) =>
        request(apiPaths.automation(id), { method: "DELETE" }).pipe(
          Effect.flatMap((response) => decodeJson(OkResponse, response)),
        ),
      listRuns: (automationId) =>
        request(apiPaths.runs(automationId === undefined ? {} : { automationId })).pipe(
          Effect.flatMap((response) => decodeJson(Schema.Array(Run), response)),
        ),
      getRun: (id) =>
        request(apiPaths.run(id)).pipe(Effect.flatMap((response) => decodeJson(Run, response))),
      getRunLogs: (id, after) =>
        request(apiPaths.runLogs(id, { after })).pipe(
          Effect.flatMap((response) => decodeJson(RunLogPage, response)),
        ),
      cancelRun: (id) =>
        request(apiPaths.runCancel(id), { method: "POST" }).pipe(
          Effect.flatMap((response) => decodeJson(Run, response)),
        ),
      retryRun: (id) =>
        request(apiPaths.runRetry(id), { method: "POST" }).pipe(
          Effect.flatMap((response) => decodeJson(Run, response)),
        ),
      trigger: (automationId, event) =>
        request(apiPaths.hook(automationId), jsonInit("POST", event)).pipe(
          Effect.flatMap((response) => decodeJson(HookResponse, response)),
        ),
    });
    return Layer.succeed(ApiClient, client);
  };

  static readonly layer = ApiClient.layerWithFetch((input, init) => globalThis.fetch(input, init));
}
