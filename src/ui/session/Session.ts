/**
 * Whether the API still takes this browser's session cookie. Any `/api/*`
 * call answered 401 signs the session out, and the root then shows the login
 * page instead of the page asked for; logging in signs it back in.
 */
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import { API_PREFIX, apiPaths, AUTH_PREFIX } from "../../routes.ts";

export type SessionShape = {
  /** The current state, then every change. */
  readonly signedOut: Stream.Stream<boolean>;
  readonly setSignedOut: (signedOut: boolean) => Effect.Effect<void>;
};

export class Session extends Context.Service<Session, SessionShape>()("auto/ui/Session") {
  /** Signed in until an API call says otherwise. */
  static readonly layer: Layer.Layer<Session> = Layer.effect(
    Session,
    Effect.map(SubscriptionRef.make(false), (ref) =>
      Session.of({
        signedOut: Stream.changes(SubscriptionRef.changes(ref)),
        setSignedOut: (signedOut) => SubscriptionRef.set(ref, signedOut),
      }),
    ),
  );
}

/**
 * A 401 from the API means the session is gone. A hook's 401 is its trigger's
 * verdict, and one of the session or sign-in routes a refused sign-in: neither is.
 */
export const endsSession = (response: HttpClientResponse.HttpClientResponse): boolean => {
  if (response.status !== 401) return false;
  const path = new URL(response.request.url, "http://ui.invalid").pathname;
  return (
    path.startsWith(`${API_PREFIX}/`) &&
    path !== apiPaths.session() &&
    !path.startsWith(`${AUTH_PREFIX}/`)
  );
};

/** `fetch` that signs the session out on a 401 that ends it. */
export const sessionHttpClient: Layer.Layer<HttpClient.HttpClient, never, Session> = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const session = yield* Session;
    const client = yield* HttpClient.HttpClient;
    return HttpClient.tap(client, (response) =>
      endsSession(response) ? session.setSignedOut(true) : Effect.void,
    );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
