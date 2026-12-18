/** The executor protocol over HTTP: claim, heartbeat, logs, finish. */
import { Context, Effect, Layer, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  ClaimResponse,
  type ClaimedRun,
  type FinishRequest,
  HeartbeatResponse,
  type LogChunkInput,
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

const ErrorBody = Schema.Struct({ error: Schema.String });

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
    const token = settings.executorToken;

    const failure = (message: string) => new ExecutorClientError({ message });

    type Reply = { readonly status: number; readonly json: unknown };

    const send = (path: string, body: unknown): Effect.Effect<Reply, ExecutorClientError> =>
      Effect.gen(function* () {
        const request = HttpClientRequest.post(`${base}${path}`).pipe(
          HttpClientRequest.bodyJsonUnsafe(body),
          token === undefined ? (self) => self : HttpClientRequest.bearerToken(token),
        );
        const response: HttpClientResponse.HttpClientResponse = yield* http
          .execute(request)
          .pipe(Effect.mapError((error) => failure(`${path}: ${error.message}`)));
        const json = yield* response.json.pipe(
          Effect.mapError((error) => failure(`${path}: unreadable response: ${error.message}`)),
        );
        return { status: response.status, json };
      });

    const decodeOk = <S extends Schema.ConstraintDecoder<unknown>>(
      path: string,
      schema: S,
      reply: Reply,
    ): Effect.Effect<S["Type"], ExecutorClientError> => {
      if (reply.status < 200 || reply.status >= 300) {
        const decoded = Schema.decodeUnknownOption(ErrorBody)(reply.json);
        const detail = decoded._tag === "Some" ? decoded.value.error : "no error message";
        return Effect.fail(failure(`${path}: HTTP ${reply.status}: ${detail}`));
      }
      return Schema.decodeUnknownEffect(schema)(reply.json).pipe(
        Effect.mapError((issue) => failure(`${path}: unexpected response: ${issue.message}`)),
      );
    };

    /** A run-scoped call: 409 means this worker no longer holds the run's lease. */
    const forRun = <S extends Schema.ConstraintDecoder<unknown>>(
      runId: RunId,
      path: string,
      body: unknown,
      schema: S,
    ): Effect.Effect<S["Type"], LeaseLost | ExecutorClientError> =>
      send(path, body).pipe(
        Effect.flatMap((reply): Effect.Effect<S["Type"], LeaseLost | ExecutorClientError> =>
          reply.status === 409
            ? Effect.fail(new LeaseLost({ id: runId, workerId: settings.workerId }))
            : decodeOk(path, schema, reply),
        ),
      );

    const workerId = settings.workerId;
    return ExecutorClient.of({
      claim: (slots) =>
        send(apiPaths.executorClaim(), { workerId, slots }).pipe(
          Effect.flatMap((reply) => decodeOk(apiPaths.executorClaim(), ClaimResponse, reply)),
          Effect.map((response) => response.runs),
        ),
      heartbeat: (runId) =>
        forRun(runId, apiPaths.executorHeartbeat(runId), { workerId }, HeartbeatResponse),
      appendLogs: (runId, chunks) =>
        forRun(runId, apiPaths.executorLogs(runId), { workerId, chunks }, LogsResponse),
      finish: (runId, outcome) =>
        forRun(runId, apiPaths.executorFinish(runId), { workerId, ...outcome }, Run),
    });
  }),
);
