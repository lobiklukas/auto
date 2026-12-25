/**
 * JSON responses and the one mapping from typed failures to HTTP statuses.
 * Every error body is `{ error, code }` with `code` = the error's tag.
 */
import { Effect, Schema } from "effect";
import type * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type {
  AutomationNotFound,
  AutomationStorageError,
  InvalidAutomation,
} from "../domain/Automation.ts";
import type {
  DeliveryNotFound,
  DeliveryNotReplayable,
  DeliveryStorageError,
  HookRejected,
  InvalidHookBody,
  TriggerFailed,
} from "../domain/Delivery.ts";
import type { NotificationStorageError } from "../domain/Notification.ts";
import type { ScheduleStorageError } from "../domain/Schedule.ts";
import type { InvalidRunState, LeaseLost, RunNotFound, RunStorageError } from "../domain/Run.ts";
import type {
  AlreadyMember,
  Forbidden,
  InvitationNotFound,
  MemberNotFound,
  TeamStorageError,
} from "../domain/Team.ts";
import type {
  SecretInUse,
  SecretNameTaken,
  SecretNotFound,
  SecretStorageError,
} from "../domain/Secret.ts";
import type { SignInError } from "./signIn.ts";

/** The caller is not authenticated for this route. */
export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {
  message: Schema.String,
}) {}

export const ErrorBody = Schema.Struct({ error: Schema.String, code: Schema.String });
export type ErrorBody = typeof ErrorBody.Type;

export type ApiError =
  | InvalidAutomation
  | AutomationNotFound
  | AutomationStorageError
  | SecretNotFound
  | SecretNameTaken
  | SecretInUse
  | SecretStorageError
  | RunNotFound
  | InvalidRunState
  | LeaseLost
  | RunStorageError
  | DeliveryNotFound
  | DeliveryNotReplayable
  | HookRejected
  | InvalidHookBody
  | TriggerFailed
  | DeliveryStorageError
  | NotificationStorageError
  | ScheduleStorageError
  | MemberNotFound
  | InvitationNotFound
  | AlreadyMember
  | Forbidden
  | TeamStorageError
  | SignInError
  | Unauthorized;

/** What a route handler may fail with: a domain error or an undecodable request. */
export type RouteError = ApiError | Schema.SchemaError | HttpServerError.HttpServerError;

const apiHeaders = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

/**
 * A JSON response encoded with `schema`, so only the schema's fields leave the
 * server. A value that does not encode is a bug, so it is a defect (500).
 */
export const json = <A>(
  schema: Schema.ConstraintCodec<A, unknown>,
  body: NoInfer<A>,
  status = 200,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.schemaJson(schema)(body, { status, headers: apiHeaders }).pipe(Effect.orDie);

/** The answer of a delete or a session change. */
export const OkBody = Schema.Struct({ ok: Schema.Boolean });

export const ok: Effect.Effect<HttpServerResponse.HttpServerResponse> = json(OkBody, { ok: true });

export const errorJson = (status: number, code: string, error: string) =>
  json(ErrorBody, { error, code }, status);

const errorResponse = (error: RouteError): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  switch (error._tag) {
    case "SchemaError":
      return errorJson(400, "InvalidRequest", error.message);
    case "HttpServerError":
      return errorJson(400, "InvalidRequest", "the request body could not be read");
    case "InvalidAutomation":
    case "InvalidHookBody":
      return errorJson(400, error._tag, error.message);
    case "Unauthorized":
    case "HookRejected":
      return errorJson(401, error._tag, error.message);
    case "Forbidden":
      return errorJson(403, error._tag, error.message);
    case "AutomationNotFound":
      return errorJson(404, error._tag, `automation not found: ${error.id}`);
    case "SecretNotFound":
      return errorJson(404, error._tag, `secret not found: ${error.id}`);
    case "RunNotFound":
      return errorJson(404, error._tag, `run not found: ${error.id}`);
    case "DeliveryNotFound":
      return errorJson(404, error._tag, `delivery not found: ${error.id}`);
    case "MemberNotFound":
      return errorJson(404, error._tag, `member not found: ${error.id}`);
    case "InvitationNotFound":
      return errorJson(404, error._tag, `invitation not found: ${error.id}`);
    case "AlreadyMember":
      return errorJson(409, error._tag, `${error.email} is already in the team`);
    case "SecretNameTaken":
      return errorJson(409, error._tag, `a secret named ${error.name} already exists`);
    case "SecretInUse":
      return errorJson(409, error._tag, `secret is used by ${error.usedBy.join(", ")}`);
    case "InvalidRunState":
    case "DeliveryNotReplayable":
      return errorJson(409, error._tag, error.message);
    case "LeaseLost":
      return errorJson(
        409,
        error._tag,
        `run ${error.id} is not leased to ${error.workerId} for attempt ${error.attempt}`,
      );
    case "AutomationStorageError":
    case "SecretStorageError":
    case "RunStorageError":
    case "DeliveryStorageError":
    case "NotificationStorageError":
    case "ScheduleStorageError":
    case "TeamStorageError":
    case "SignInError":
    case "TriggerFailed":
      return errorJson(500, error._tag, error.message);
  }
};

/** Runs a handler and answers its typed failures with their `{ error, code }` response. */
export const respond = <R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, RouteError, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  handler.pipe(Effect.catch(errorResponse));
