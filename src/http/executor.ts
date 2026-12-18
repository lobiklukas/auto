/** The executor protocol routes (bearer `AUTO_EXECUTOR_TOKEN`). */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { RunQueue } from "../core/runQueue.ts";
import { ClaimRequest, FinishRequest, HeartbeatRequest, LogsRequest } from "../domain/Executor.ts";
import { RunId } from "../domain/Ids.ts";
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
    return json({ runs: yield* queue.claim(body) });
  }),
);

const heartbeat = executorRoute(
  "POST",
  PATTERNS.executorHeartbeat,
  Effect.gen(function* () {
    const { pathParams, body } = yield* HttpRouter.schemaJson(RunRequest(HeartbeatRequest));
    const queue = yield* RunQueue;
    return json(yield* queue.heartbeat(pathParams.id, body.workerId));
  }),
);

const logs = executorRoute(
  "POST",
  PATTERNS.executorLogs,
  Effect.gen(function* () {
    const { pathParams, body } = yield* HttpRouter.schemaJson(RunRequest(LogsRequest));
    const queue = yield* RunQueue;
    return json(yield* queue.appendLogs(pathParams.id, body.workerId, body.chunks));
  }),
);

const finish = executorRoute(
  "POST",
  PATTERNS.executorFinish,
  Effect.gen(function* () {
    const { pathParams, body } = yield* HttpRouter.schemaJson(RunRequest(FinishRequest));
    const queue = yield* RunQueue;
    return json(yield* queue.finish(pathParams.id, body));
  }),
);

export const executorRoutes = Layer.mergeAll(claim, heartbeat, logs, finish);
