/** Run routes: list, detail, logs, cancel, retry. */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Runs } from "../core/runs.ts";
import { AutomationId, RunId } from "../domain/Ids.ts";
import {
  LogCursor,
  LogPageLimit,
  Run,
  RunListLimit,
  RunLogPage,
  RunStatus,
} from "../domain/Run.ts";
import { PATTERNS } from "../routes.ts";
import { adminRoute } from "./auth.ts";
import { json } from "./respond.ts";

const IdPath = Schema.Struct({ id: RunId });
const RunList = Schema.Array(Run);

const ListQuery = Schema.Struct({
  automationId: Schema.optional(AutomationId),
  status: Schema.optional(RunStatus),
  limit: Schema.optional(Schema.NumberFromString.pipe(Schema.decodeTo(RunListLimit))),
});

const LogsQuery = Schema.Struct({
  id: RunId,
  after: Schema.optional(Schema.NumberFromString.pipe(Schema.decodeTo(LogCursor))),
  limit: Schema.optional(Schema.NumberFromString.pipe(Schema.decodeTo(LogPageLimit))),
});

const list = adminRoute(
  "GET",
  PATTERNS.runs,
  Effect.gen(function* () {
    const query = yield* HttpRouter.schemaParams(ListQuery);
    const runs = yield* Runs;
    return yield* json(RunList, yield* runs.list(query));
  }),
);

const get = adminRoute(
  "GET",
  PATTERNS.run,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const runs = yield* Runs;
    return yield* json(Run, yield* runs.get(id));
  }),
);

const logs = adminRoute(
  "GET",
  PATTERNS.runLogs,
  Effect.gen(function* () {
    const { id, after, limit } = yield* HttpRouter.schemaParams(LogsQuery);
    const runs = yield* Runs;
    return yield* json(RunLogPage, yield* runs.logs(id, { after, limit }));
  }),
);

const cancel = adminRoute(
  "POST",
  PATTERNS.runCancel,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const runs = yield* Runs;
    return yield* json(Run, yield* runs.cancel(id));
  }),
);

const retry = adminRoute(
  "POST",
  PATTERNS.runRetry,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(IdPath);
    const runs = yield* Runs;
    return yield* json(Run, yield* runs.retry(id), 201);
  }),
);

export const runRoutes = Layer.mergeAll(list, get, logs, cancel, retry);
