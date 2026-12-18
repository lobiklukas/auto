/**
 * The portable HTTP API: health, automations CRUD, runs, and the trigger
 * endpoint. The same routes answer on a Cloudflare Worker and inside tests.
 */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Automations } from "./core/automations.ts";
import { Runs } from "./core/runs.ts";
import { type AutomationError, AutomationInput } from "./domain/Automation.ts";
import { AutomationId, RunId } from "./domain/Ids.ts";
import type { RunError } from "./domain/Run.ts";
import { PATTERNS } from "./routes.ts";

const apiHeaders = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

const json = (body: unknown, status = 200): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: apiHeaders });

type ApiError = AutomationError | RunError;

/** Exhaustive mapping from the domain's typed failures to HTTP responses. */
const errorResponse = (error: ApiError): HttpServerResponse.HttpServerResponse => {
  switch (error._tag) {
    case "AutomationNotFound":
      return json({ error: `automation not found: ${error.id}` }, 404);
    case "RunNotFound":
      return json({ error: `run not found: ${error.id}` }, 404);
    case "InvalidAutomation":
      return json({ error: error.message }, 400);
    case "AutomationStorageError":
    case "RunStorageError":
      return json({ error: error.message }, 500);
    default: {
      const _exhaustive: never = error;
      return json({ error: `unexpected error: ${String(_exhaustive)}` }, 500);
    }
  }
};

const handle = <A, E extends ApiError>(
  effect: Effect.Effect<A, E>,
  onSuccess: (value: A) => HttpServerResponse.HttpServerResponse,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.match(effect, { onSuccess, onFailure: errorResponse });

const MessageOnly = Schema.Struct({ message: Schema.String });

const errorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  const decoded = Schema.decodeUnknownOption(MessageOnly)(error);
  return decoded._tag === "Some" ? decoded.value.message : "invalid request";
};

type Decoded<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly response: HttpServerResponse.HttpServerResponse };

/** Defers request-decoding errors into a 400 JSON response instead of the 500 boundary. */
const decodeOr400 = <A, E, R>(
  decode: Effect.Effect<A, E, R>,
): Effect.Effect<Decoded<A>, never, R> =>
  Effect.match(decode, {
    onSuccess: (value) => ({ ok: true as const, value }),
    onFailure: (error) => ({
      ok: false as const,
      response: json({ error: errorMessage(error) }, 400),
    }),
  });

const CreateAutomationRequest = Schema.Struct({ body: AutomationInput });
const PathId = Schema.Struct({ id: AutomationId });
const RunPathId = Schema.Struct({ id: RunId });
const RunsQuery = Schema.Struct({ automationId: Schema.optional(AutomationId) });

/** Reads an optional JSON body: an empty body is `{}`, invalid JSON is a 400. */
const readOptionalJson = Effect.fn("api.readOptionalJson")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const text = yield* request.text;
  if (text.trim() === "") {
    const empty: unknown = {};
    return empty;
  }
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(text);
});

const health = HttpRouter.add("GET", PATTERNS.health, json({ name: "auto", status: "ok" }));

const listAutomations = HttpRouter.add(
  "GET",
  PATTERNS.automations,
  Effect.gen(function* () {
    const automations = yield* Automations;
    return yield* handle(automations.list(), json);
  }),
);

const createAutomation = HttpRouter.add(
  "POST",
  PATTERNS.automations,
  Effect.gen(function* () {
    const decoded = yield* decodeOr400(HttpRouter.schemaJson(CreateAutomationRequest));
    if (!decoded.ok) return decoded.response;
    const automations = yield* Automations;
    return yield* handle(automations.create(decoded.value.body), (automation) =>
      json(automation, 201),
    );
  }),
);

const removeAutomation = HttpRouter.add(
  "DELETE",
  PATTERNS.automation,
  Effect.gen(function* () {
    const decoded = yield* decodeOr400(HttpRouter.schemaPathParams(PathId));
    if (!decoded.ok) return decoded.response;
    const automations = yield* Automations;
    return yield* handle(automations.remove(decoded.value.id).pipe(Effect.as({ ok: true })), json);
  }),
);

const listRuns = HttpRouter.add(
  "GET",
  PATTERNS.runs,
  Effect.gen(function* () {
    const decoded = yield* decodeOr400(HttpRouter.schemaParams(RunsQuery));
    if (!decoded.ok) return decoded.response;
    const runs = yield* Runs;
    return yield* handle(runs.list(decoded.value.automationId), json);
  }),
);

const getRun = HttpRouter.add(
  "GET",
  PATTERNS.run,
  Effect.gen(function* () {
    const decoded = yield* decodeOr400(HttpRouter.schemaPathParams(RunPathId));
    if (!decoded.ok) return decoded.response;
    const runs = yield* Runs;
    return yield* handle(runs.get(decoded.value.id), json);
  }),
);

/**
 * The trigger endpoint: any JSON body (or none) is the event. It runs the
 * workflow synchronously and answers with the run record (logs, exit code, status).
 */
const trigger = HttpRouter.add(
  "POST",
  PATTERNS.hook,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const idDecoded = yield* decodeOr400(HttpRouter.schemaPathParams(PathId));
    if (!idDecoded.ok) return idDecoded.response;
    const eventDecoded = yield* decodeOr400(readOptionalJson(request));
    if (!eventDecoded.ok) return eventDecoded.response;
    const runs = yield* Runs;
    return yield* handle(runs.trigger(idDecoded.value.id, eventDecoded.value), json);
  }),
);

const notFound = HttpRouter.add("*", "*", json({ error: "not found" }, 404));

export const apiRoutes = Layer.mergeAll(
  health,
  listAutomations,
  createAutomation,
  removeAutomation,
  listRuns,
  getRun,
  trigger,
  notFound,
);
