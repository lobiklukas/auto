/** The executor protocol over HTTP: claim, heartbeat, logs, finish. */
import { Context, Duration, Effect, Layer, Option, Schema, SchemaIssue } from "effect";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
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
} from "../domain/Executor.ts";
import type { RunId } from "../domain/Ids.ts";
import { LeaseLost, Run } from "../domain/Run.ts";
import { apiPaths } from "../routes.ts";
import { ExecutorSettings } from "./settings.ts";

export class ExecutorClientError extends Schema.TaggedError<ExecutorClientError>()(
  "ExecutorClientError",
  { message: Schema.String },
) {}

export type ExecutorClientShape = {
  readonly claim: (slots: number) => Effect.Effect<ReadonlyArray<ClaimedRun>, ExecutorClientError>;
  readonly heartbeat: (
    runId: RunId,
  ) => Effect.Effect<HeartbeatResponse, LeaseLost | ExecutorClientError>;
  readonly appendLogs: (
    runId: RunId,
    chunks: ReadonlyArray<LogChunkInput>,
  ) => Effect.Effect<LogsResponse, LeaseLost | ExecutorClientError>;
  readonly finish: (
    runId: RunId,
    outcome: Omit<FinishRequest, "workerId">,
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

type Reply = { readonly status: number; readonly json: unknown };

export const ExecutorClientLive: Layer.Layer<
  ExecutorClient,
  never,
  HttpClient.HttpClient | ExecutorSettings
> = Layer.effect(
  ExecutorClient,
  Effect.gen(function* () {
    const settings = yield* ExecutorSettings;
    const http = yield* HttpClient.HttpClient;
    const base = settings.apiUrl.replace(/\/$/, "");
    const workerId = settings.workerId;
    const authorize = Option.match(settings.executorToken, {
      onNone: () => (request: HttpClientRequest.HttpClientRequest) => request,
      onSome: (token) => HttpClientRequest.bearerToken(token),
    });

    const failure = (message: string) => new ExecutorClientError({ message });

    /** One POST, bounded by the request timeout: a stalled call never holds up the next heartbeat. */
    const send = Effect.fn("ExecutorClient.send")(
      function* (path: string, setBody: SetBody) {
        const request = yield* setBody(authorize(HttpClientRequest.post(`${base}${path}`))).pipe(
          Effect.mapError((error) =>
            failure(
              `${path}: could not encode the request: ${error.reason._tag === "SchemaError" ? formatIssue(error.reason.issue) : "not JSON"}`,
            ),
          ),
        );
        const response = yield* http
          .execute(request)
          .pipe(Effect.mapError((error) => failure(`${path}: ${error.message}`)));
        const json = yield* response.json.pipe(
          Effect.mapError((error) => failure(`${path}: unreadable response: ${error.message}`)),
        );
        const reply: Reply = { status: response.status, json };
        return reply;
      },
      (effect, path) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: settings.requestTimeout,
            orElse: () =>
              Effect.fail(
                failure(`${path}: no response within ${Duration.format(settings.requestTimeout)}`),
              ),
          }),
        ),
    );

    const decodeOk = Effect.fn("ExecutorClient.decodeOk")(function* <
      S extends Schema.ConstraintDecoder<unknown>,
    >(path: string, schema: S, reply: Reply) {
      if (reply.status < 200 || reply.status >= 300) {
        const detail = Option.match(Schema.decodeUnknownOption(ErrorBody)(reply.json), {
          onNone: () => "no error message",
          onSome: (body) => body.error,
        });
        return yield* failure(`${path}: HTTP ${reply.status}: ${detail}`);
      }
      return yield* Schema.decodeUnknownEffect(schema)(reply.json).pipe(
        Effect.mapError((issue) => failure(`${path}: unexpected response: ${issue.message}`)),
      );
    });

    /** A run-scoped call: 409 means this worker no longer holds the run's lease. */
    const forRun = Effect.fn("ExecutorClient.forRun")(function* <
      S extends Schema.ConstraintDecoder<unknown>,
    >(runId: RunId, path: string, setBody: SetBody, schema: S) {
      const reply = yield* send(path, setBody);
      if (reply.status === 409) return yield* new LeaseLost({ id: runId, workerId });
      return yield* decodeOk(path, schema, reply);
    });

    const claim = Effect.fn("ExecutorClient.claim")(function* (slots: number) {
      const path = apiPaths.executorClaim();
      const reply = yield* send(
        path,
        HttpClientRequest.schemaBodyJson(ClaimRequest)({ workerId, slots }),
      );
      const response = yield* decodeOk(path, ClaimResponse, reply);
      return response.runs;
    });

    const heartbeat = Effect.fn("ExecutorClient.heartbeat")(function* (runId: RunId) {
      return yield* forRun(
        runId,
        apiPaths.executorHeartbeat(runId),
        HttpClientRequest.schemaBodyJson(HeartbeatRequest)({ workerId }),
        HeartbeatResponse,
      );
    });

    const appendLogs = Effect.fn("ExecutorClient.appendLogs")(function* (
      runId: RunId,
      chunks: ReadonlyArray<LogChunkInput>,
    ) {
      return yield* forRun(
        runId,
        apiPaths.executorLogs(runId),
        HttpClientRequest.schemaBodyJson(LogsRequest)({ workerId, chunks }),
        LogsResponse,
      );
    });

    const finish = Effect.fn("ExecutorClient.finish")(function* (
      runId: RunId,
      outcome: Omit<FinishRequest, "workerId">,
    ) {
      return yield* forRun(
        runId,
        apiPaths.executorFinish(runId),
        HttpClientRequest.schemaBodyJson(FinishRequest)({ workerId, ...outcome }),
        Run,
      );
    });

    return ExecutorClient.of({ claim, heartbeat, appendLogs, finish });
  }),
);
