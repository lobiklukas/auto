/**
 * The seam to the sign-in library: its own routes, the member a session cookie
 * belongs to, and signing out. The platform provides it (`src/platform/signIn/`);
 * `signInOff` stands in for a server without user sign-in.
 */
import { Context, Effect, Layer, Option, Schema } from "effect";
import type * as Cookies from "effect/http/Cookies";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { Member, SignInMethod } from "../domain/Team.ts";

/** A session could not be read or ended. */
export class SignInError extends Schema.TaggedError<SignInError>()("SignInError", {
  message: Schema.String,
}) {}

export type SignInSession = {
  readonly member: Member;
  /** Set when reading the session extended it. */
  readonly cookies: Cookies.Cookies;
};

type Request = HttpServerRequest.HttpServerRequest;

export type SignInShape = {
  readonly methods: ReadonlyArray<SignInMethod>;
  /** Where people sign in; none when user sign-in is off. */
  readonly url: Option.Option<string>;
  /** Answers `/api/auth/*`; none when user sign-in is off. */
  readonly routes: Option.Option<
    Effect.Effect<HttpServerResponse.HttpServerResponse, SignInError, Request>
  >;
  readonly session: Effect.Effect<Option.Option<SignInSession>, SignInError, Request>;
  /** Ends the request's session, if it has one; the cookies to expire. */
  readonly signOut: Effect.Effect<Option.Option<Cookies.Cookies>, SignInError, Request>;
};

export class SignIn extends Context.Service<SignIn, SignInShape>()("auto/SignIn") {}

export const signInOff: Layer.Layer<SignIn> = Layer.succeed(
  SignIn,
  SignIn.of({
    methods: [],
    url: Option.none(),
    routes: Option.none(),
    session: Effect.succeedNone,
    signOut: Effect.succeedNone,
  }),
);
