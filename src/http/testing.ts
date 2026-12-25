/**
 * Serves the portable routes in-process for tests: a `fetch` that answers
 * with `src/api.ts` over the services of the calling Effect.
 */
import { Effect, Layer, Option, Redacted } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { apiRoutes } from "../api.ts";
import type { CoreServices } from "../core/app.ts";
import { ApiAuth, makeApiAuth } from "./auth.ts";
import { SignIn, signInOff } from "./signIn.ts";

export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** The tokens, and no user sign-in. */
export const apiAuthLayer = (
  tokens: { readonly admin?: string; readonly executor?: string } = {},
) =>
  Layer.merge(
    Layer.effect(
      ApiAuth,
      makeApiAuth({
        adminToken: Option.map(Option.fromNullishOr(tokens.admin), Redacted.make),
        executorToken: Option.map(Option.fromNullishOr(tokens.executor), Redacted.make),
      }),
    ),
    signInOff,
  );

/** A fetch against the API, resolving relative URLs against `http://auto.test`. */
export const inProcessApi = Effect.gen(function* () {
  const context = yield* Effect.context<CoreServices | ApiAuth | SignIn>();
  const web = yield* Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(apiRoutes, { disableLogger: true })),
    (handler) => Effect.promise(() => handler.dispose()),
  );
  const fetch: Fetch = (input, init) =>
    web.handler(
      new Request(typeof input === "string" ? new URL(input, "http://auto.test") : input, init),
      context,
    );
  return fetch;
});
