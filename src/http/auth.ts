/**
 * API authentication. Admin routes take `Authorization: Bearer $AUTO_ADMIN_TOKEN`
 * or the `auto_session` cookie; executor routes take `$AUTO_EXECUTOR_TOKEN`.
 * An unset admin token turns the admin check off (local dev). Executor routes
 * fail closed: without an executor token they are open only while the admin
 * token is unset too, because a claim carries decrypted secrets. The platform
 * warns at start.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { constantTimeEqual } from "../core/constantTime.ts";
import { type RouteError, respond, Unauthorized } from "./respond.ts";

export const SESSION_COOKIE = "auto_session";

export type ApiAuthShape = {
  /** The admin token and the session cookie value derived from it; none = auth off. */
  readonly admin: Option.Option<{
    readonly token: Redacted.Redacted<string>;
    readonly session: Redacted.Redacted<string>;
  }>;
  readonly executorToken: Option.Option<Redacted.Redacted<string>>;
};

export class ApiAuth extends Context.Service<ApiAuth, ApiAuthShape>()("auto/ApiAuth") {}

/**
 * The cookie holds a digest of the admin token rather than the token itself,
 * so a leaked cookie does not reveal the bearer token; rotating the token
 * ends every session.
 */
const sessionValue = (token: Redacted.Redacted<string>): Effect.Effect<Redacted.Redacted<string>> =>
  Effect.tryPromise(() =>
    globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`auto-session:${Redacted.value(token)}`),
    ),
  ).pipe(
    // SHA-256 over bytes is always available; a rejection is a broken runtime.
    Effect.orDie,
    Effect.map((digest) => Redacted.make(Hex.encode(new Uint8Array(digest)))),
  );

export const makeApiAuth = Effect.fn("ApiAuth.make")(function* (tokens: {
  readonly adminToken: Option.Option<Redacted.Redacted<string>>;
  readonly executorToken: Option.Option<Redacted.Redacted<string>>;
}) {
  const admin = yield* Option.match(tokens.adminToken, {
    onNone: () => Effect.succeed(Option.none()),
    onSome: (token) =>
      sessionValue(token).pipe(Effect.map((session) => Option.some({ token, session }))),
  });
  return ApiAuth.of({ admin, executorToken: tokens.executorToken });
});

const bearerToken = (request: HttpServerRequest.HttpServerRequest): string | undefined => {
  const header = request.headers["authorization"];
  const match = header === undefined ? null : /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1]?.trim();
};

const matches = (presented: string | undefined, expected: Redacted.Redacted<string>): boolean =>
  presented !== undefined && constantTimeEqual(presented, Redacted.value(expected));

export const requireAdmin = Effect.gen(function* () {
  const { admin } = yield* ApiAuth;
  if (Option.isNone(admin)) return;
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (
    matches(bearerToken(request), admin.value.token) ||
    matches(request.cookies[SESSION_COOKIE], admin.value.session)
  ) {
    return;
  }
  return yield* new Unauthorized({ message: "an admin token or session is required" });
});

export const requireExecutor = Effect.gen(function* () {
  const { admin, executorToken } = yield* ApiAuth;
  if (Option.isNone(executorToken)) {
    if (Option.isNone(admin)) return;
    return yield* new Unauthorized({
      message: "AUTO_EXECUTOR_TOKEN is not set, so the executor routes are closed",
    });
  }
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (matches(bearerToken(request), executorToken.value)) return;
  return yield* new Unauthorized({ message: "the executor token is required" });
});

type Method = "GET" | "POST" | "PATCH" | "DELETE";

/** A route anyone can call (health, session, hooks). */
export const publicRoute = <R>(
  method: Method,
  path: HttpRouter.PathInput,
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, RouteError, R>,
) => HttpRouter.add(method, path, respond(handler));

/** A route behind the admin token or session. */
export const adminRoute = <R>(
  method: Method,
  path: HttpRouter.PathInput,
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, RouteError, R>,
) => HttpRouter.add(method, path, respond(Effect.andThen(requireAdmin, handler)));

/** A route behind the executor token. */
export const executorRoute = <R>(
  method: Method,
  path: HttpRouter.PathInput,
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, RouteError, R>,
) => HttpRouter.add(method, path, respond(Effect.andThen(requireExecutor, handler)));
