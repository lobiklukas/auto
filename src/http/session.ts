/** Health, and signing in and out: the admin token's cookie, and the sign-in library's own routes. */
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { constantTimeEqual } from "../core/constantTime.ts";
import { SessionLogin } from "../domain/Session.ts";
import { SignInMethods, Viewer } from "../domain/Team.ts";
import { PATTERNS } from "../routes.ts";
import { ApiAuth, CurrentViewer, publicRoute, SESSION_COOKIE, userRoute } from "./auth.ts";
import { errorJson, json, ok, Unauthorized } from "./respond.ts";
import { SignIn } from "./signIn.ts";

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

const viewer = userRoute(
  "GET",
  PATTERNS.session,
  Effect.flatMap(CurrentViewer, (current) => json(Viewer, current)),
);

const logout = publicRoute(
  "DELETE",
  PATTERNS.session,
  Effect.gen(function* () {
    const expired = yield* (yield* SignIn).signOut;
    const response = HttpServerResponse.expireCookieUnsafe(yield* ok, SESSION_COOKIE, {
      path: "/",
    });
    return Option.match(expired, {
      onNone: () => response,
      onSome: (cookies) => HttpServerResponse.mergeCookies(response, cookies),
    });
  }),
);

const methods = publicRoute(
  "GET",
  PATTERNS.signIn,
  Effect.flatMap(SignIn, (signIn) => json(SignInMethods, { methods: signIn.methods })),
);

const library = Effect.flatMap(SignIn, (signIn) =>
  Option.getOrElse(signIn.routes, () => errorJson(404, "NotFound", "user sign-in is off")),
);

export const sessionRoutes = Layer.mergeAll(
  health,
  login,
  viewer,
  logout,
  methods,
  publicRoute("GET", PATTERNS.auth, library),
  publicRoute("POST", PATTERNS.auth, library),
);
