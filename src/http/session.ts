/** Health and the cookie session the UI uses instead of a bearer token. */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { constantTimeEqual } from "../core/constantTime.ts";
import { SessionLogin } from "../domain/Session.ts";
import { PATTERNS } from "../routes.ts";
import { ApiAuth, publicRoute, SESSION_COOKIE } from "./auth.ts";
import { json, ok, Unauthorized } from "./respond.ts";

const SESSION_DAYS = 30;

const Health = Schema.Struct({ name: Schema.String, status: Schema.String });

const health = publicRoute("GET", PATTERNS.health, json(Health, { name: "auto", status: "ok" }));

const login = publicRoute(
  "POST",
  PATTERNS.session,
  Effect.gen(function* () {
    const { body } = yield* HttpRouter.schemaJson(Schema.Struct({ body: SessionLogin }));
    const { admin } = yield* ApiAuth;
    if (Option.isNone(admin)) return yield* ok;
    if (!constantTimeEqual(Redacted.value(body.token), Redacted.value(admin.value.token))) {
      return yield* new Unauthorized({ message: "invalid admin token" });
    }
    const request = yield* HttpServerRequest.HttpServerRequest;
    const secure = Option.exists(
      HttpServerRequest.toURL(request),
      (url) => url.protocol === "https:",
    );
    return (yield* ok).pipe(
      HttpServerResponse.setCookieUnsafe(SESSION_COOKIE, Redacted.value(admin.value.session), {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure,
        maxAge: `${SESSION_DAYS} days`,
      }),
    );
  }),
);

const logout = publicRoute(
  "DELETE",
  PATTERNS.session,
  ok.pipe(Effect.map(HttpServerResponse.expireCookieUnsafe(SESSION_COOKIE, { path: "/" }))),
);

export const sessionRoutes = Layer.mergeAll(health, login, logout);
