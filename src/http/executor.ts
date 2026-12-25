/** The executor protocol routes (bearer `AUTO_EXECUTOR_TOKEN`). */
import { Effect, Layer, Schema } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { RunQueue } from "../core/runQueue.ts";
import {
  ClaimRequest,
  ClaimResponse,
  FinishRequest,
  HeartbeatRequest,
  HeartbeatResponse,
  LogsRequest,
  LogsResponse,
  SpansRequest,
  SpansResponse,
} from "../domain/Executor.ts";
import { RunId } from "../domain/Ids.ts";
import { Run } from "../domain/Run.ts";
import { PATTERNS } from "../routes.ts";
import { executorRoute } from "./auth.ts";
import { json } from "./respond.ts";

const RunRequest = <S extends Schema.Top>(body: S) =>
  Schema.Struct({ pathParams: Schema.Struct({ id: RunId }), body });

const claim = executorRoute(
  "POST",
  PATTERNS.executorClaim,
  Effect.gen(function* () {
    const { body } = yield* HttpRouter.schemaJson(Schema.Struct({ body: ClaimRequest }));
    const queue = yield* RunQueue;
    return yield* json(ClaimResponse, { runs: yield* queue.claim(body) });
  }),
);

const heartbeat = executorRoute(
  "POST",
  PATTERNS.executorHeartbeat,
  Effect.gen(function* () {
    const { pathParams, body } = yield* HttpRouter.schemaJson(RunRequest(HeartbeatRequest));
    const queue = yield* RunQueue;
    return yield* json(HeartbeatResponse, yield* queue.heartbeat(pathParams.id, body));
  }),
);

const logs = executorRoute(
  "POST",
  PATTERNS.executorLogs,
  Effect.gen(function* () {
    const { pathParams, body } = yield* HttpRouter.schemaJson(RunRequest(LogsRequest));
    const queue = yield* RunQueue;
    const { chunks, ...lease } = body;
    return yield* json(LogsResponse, yield* queue.appendLogs(pathParams.id, lease, chunks));
  }),
);

const spans = executorRoute(
  "POST",
  PATTERNS.executorSpans,
  Effect.gen(function* () {
    const { pathParams, body } = yield* HttpRouter.schemaJson(RunRequest(SpansRequest));
    const queue = yield* RunQueue;
    const { spans: recorded, ...lease } = body;
    return yield* json(SpansResponse, yield* queue.appendSpans(pathParams.id, lease, recorded));
  }),
);

const finish = executorRoute(
  "POST",
  PATTERNS.executorFinish,
  Effect.gen(function* () {
    const { pathParams, body } = yield* HttpRouter.schemaJson(RunRequest(FinishRequest));
    const queue = yield* RunQueue;
    return yield* json(Run, yield* queue.finish(pathParams.id, body));
  }),
);

export const executorRoutes = Layer.mergeAll(claim, heartbeat, logs, spans, finish);
