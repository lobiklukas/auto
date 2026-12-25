/** The executor protocol over HTTP: claim, heartbeat, logs, spans, finish. */
import { Context, Duration, Effect, flow, Layer, Option, Schema, SchemaIssue } from "effect";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  ClaimRequest,
  ClaimResponse,
  type ClaimedRun,
  FinishRequest,
  HeartbeatRequest,
  HeartbeatResponse,
  type LogChunkInput,
  LogsRequest,
  LogsResponse,
  SpansRequest,
  SpansResponse,
} from "../domain/Executor.ts";
import type { RunId } from "../domain/Ids.ts";
import { LeaseLost, Run } from "../domain/Run.ts";
import type { Span } from "../domain/Span.ts";
import { apiPaths } from "../routes.ts";
import { ExecutorSettings, WorkerSettings } from "./settings.ts";

export class ExecutorClientError extends Schema.TaggedError<ExecutorClientError>()(
  "ExecutorClientError",
  {
    message: Schema.String,
    /** The server's HTTP status; null when no answer came (network, timeout) or the request did not encode. */
    status: Schema.NullOr(Schema.Int),
  },
) {}

/** A failure worth retrying: no answer came, or the server failed (5xx). A 4xx is the request's fault. */
export const isTransient = (error: ExecutorClientError): boolean =>
  error.status === null || error.status >= 500;

/** The claimed attempt of a run: run-scoped calls act under its lease. */
export type RunAttempt = { readonly id: RunId; readonly attempt: number };

export type Outcome = Omit<FinishRequest, "workerId" | "attempt">;

export type ExecutorClientShape = {
  readonly claim: (slots: number) => Effect.Effect<ReadonlyArray<ClaimedRun>, ExecutorClientError>;
  readonly heartbeat: (
    run: RunAttempt,
  ) => Effect.Effect<HeartbeatResponse, LeaseLost | ExecutorClientError>;
  readonly appendLogs: (
    run: RunAttempt,
    chunks: ReadonlyArray<LogChunkInput>,
  ) => Effect.Effect<LogsResponse, LeaseLost | ExecutorClientError>;
  readonly appendSpans: (
    run: RunAttempt,
    spans: ReadonlyArray<Span>,
  ) => Effect.Effect<SpansResponse, LeaseLost | ExecutorClientError>;
  readonly finish: (
    run: RunAttempt,
    outcome: Outcome,
  ) => Effect.Effect<Run, LeaseLost | ExecutorClientError>;
};

export class ExecutorClient extends Context.Service<ExecutorClient, ExecutorClientShape>()(
  "auto/executor/ExecutorClient",
) {}

const formatIssue = SchemaIssue.makeFormatterDefault();
const ErrorBody = Schema.Struct({ error: Schema.String });

type SetBody = (
  request: HttpClientRequest.HttpClientRequest,
) => Effect.Effect<HttpClientRequest.HttpClientRequest, HttpBody.HttpBodyError>;

export const ExecutorClientLive: Layer.Layer<
  ExecutorClient,
  never,
  HttpClient.HttpClient | ExecutorSettings | WorkerSettings
> = Layer.effect(
  ExecutorClient,
  Effect.gen(function* () {
    const settings = yield* ExecutorSettings;
    const { executorToken, requestTimeout } = yield* WorkerSettings;
    const workerId = settings.workerId;
    const authorize = Option.match(executorToken, {
      onNone: () => (request: HttpClientRequest.HttpClientRequest) => request,
      onSome: (token) => HttpClientRequest.bearerToken(token),
    });
    const api = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(
        flow(HttpClientRequest.prependUrl(settings.apiUrl.replace(/\/$/, "")), authorize),
      ),
    );

    const failure = (message: string, status: number | null = null) =>
      new ExecutorClientError({ message, status });

    /** An error status with the server's `{ error }` message, or without one when the body is not that JSON. */
    const statusFailure = (path: string, response: HttpClientResponse.HttpClientResponse) =>
      response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(ErrorBody)),
        Effect.matchEffect({
          onFailure: () =>
            Effect.fail(failure(`${path}: HTTP ${response.status}`, response.status)),
          onSuccess: (body) =>
            Effect.fail(
              failure(`${path}: HTTP ${response.status}: ${body.error}`, response.status),
            ),
        }),
      );

    /**
     * One POST whose response is decoded with `schema` when its status is 2xx;
     * `conflict` answers a 409. The whole call is bounded by the request
     * timeout, so a stalled one never holds up the next heartbeat.
     */
    const post = Effect.fn("ExecutorClient.post")(
      function* <S extends Schema.ConstraintDecoder<unknown>, C = never>(
        path: string,
        setBody: SetBody,
        schema: S,
        conflict?: () => C,
      ) {
        const request = yield* setBody(HttpClientRequest.post(path)).pipe(
          Effect.mapError((error) =>
            failure(
              `${path}: could not encode the request: ${error.reason._tag === "SchemaError" ? formatIssue(error.reason.issue) : "not JSON"}`,
            ),
          ),
        );
        const response = yield* api
          .execute(request)
          .pipe(Effect.mapError((error) => failure(`${path}: ${error.message}`)));
        if (response.status === 409 && conflict !== undefined)
          return yield* Effect.fail(conflict());
        if (response.status < 200 || response.status >= 300) {
          return yield* statusFailure(path, response);
        }
        return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
          Effect.mapError((error) =>
            failure(`${path}: unexpected response: ${error.message}`, response.status),
          ),
        );
      },
      (effect, path) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: requestTimeout,
            orElse: () =>
              Effect.fail(
                failure(`${path}: no response within ${Duration.format(requestTimeout)}`),
              ),
          }),
        ),
    );

    /** A run-scoped call: 409 means the run is no longer held under this attempt's lease. */
    const lost = (run: RunAttempt) => () =>
      new LeaseLost({ id: run.id, workerId, attempt: run.attempt });

    const claim = Effect.fn("ExecutorClient.claim")(function* (slots: number) {
      const response = yield* post(
        apiPaths.executorClaim(),
        HttpClientRequest.schemaBodyJson(ClaimRequest)({ workerId, slots }),
        ClaimResponse,
      );
      return response.runs;
    });

    const heartbeat = Effect.fn("ExecutorClient.heartbeat")(function* (run: RunAttempt) {
      return yield* post(
        apiPaths.executorHeartbeat(run.id),
        HttpClientRequest.schemaBodyJson(HeartbeatRequest)({ workerId, attempt: run.attempt }),
        HeartbeatResponse,
        lost(run),
      );
    });

    const appendLogs = Effect.fn("ExecutorClient.appendLogs")(function* (
      run: RunAttempt,
      chunks: ReadonlyArray<LogChunkInput>,
    ) {
      return yield* post(
        apiPaths.executorLogs(run.id),
        HttpClientRequest.schemaBodyJson(LogsRequest)({ workerId, attempt: run.attempt, chunks }),
        LogsResponse,
        lost(run),
      );
    });

    const appendSpans = Effect.fn("ExecutorClient.appendSpans")(function* (
      run: RunAttempt,
      spans: ReadonlyArray<Span>,
    ) {
      return yield* post(
        apiPaths.executorSpans(run.id),
        HttpClientRequest.schemaBodyJson(SpansRequest)({ workerId, attempt: run.attempt, spans }),
        SpansResponse,
        lost(run),
      );
    });

    const finish = Effect.fn("ExecutorClient.finish")(function* (
      run: RunAttempt,
      outcome: Outcome,
    ) {
      return yield* post(
        apiPaths.executorFinish(run.id),
        HttpClientRequest.schemaBodyJson(FinishRequest)({
          workerId,
          attempt: run.attempt,
          ...outcome,
        }),
        Run,
        lost(run),
      );
    });

    return ExecutorClient.of({ claim, heartbeat, appendLogs, appendSpans, finish });
  }),
);
