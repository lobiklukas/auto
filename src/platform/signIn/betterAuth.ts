/**
 * User sign-in with Better Auth over the server's own database: Google, GitHub
 * and an emailed link. Only an invited, verified address becomes a user (the
 * `user.create` hook), with the role its invitation gives.
 */
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { magicLink } from "better-auth/plugins/magic-link";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import * as Cookies from "effect/http/Cookies";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { signInEmail } from "../../core/emails.ts";
import { messageOf } from "../../core/errorMessage.ts";
import { Mailer } from "../../core/mailer.ts";
import { Team } from "../../core/team.ts";
import { EmailAddress, Role, type SignInMethod } from "../../domain/Team.ts";
import { UserId } from "../../domain/Ids.ts";
import { SignIn, SignInError, signInOff } from "../../http/signIn.ts";
import { AUTH_PREFIX } from "../../routes.ts";

export type OAuthApp = {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted<string>;
};

export type SignInConfig = {
  /** Signs the cookies and encrypts the providers' tokens. */
  readonly secret: Redacted.Redacted<string>;
  readonly publicUrl: URL;
  readonly google: Option.Option<OAuthApp>;
  readonly github: Option.Option<OAuthApp>;
};

/** What differs per host. */
export type SignInHost = {
  /** The database that holds the stores, without transactions. */
  readonly database: NonNullable<BetterAuthOptions["database"]>;
  /** The header the proxy in front sets to the client's address, for the rate limits. */
  readonly ipHeader: string;
};

/** Error codes a refused sign-up redirects back with (`/?error=…`); the login page explains them. */
export const NOT_INVITED = "not_invited";
export const EMAIL_NOT_VERIFIED = "email_not_verified";

const DAY_SECONDS = 24 * 60 * 60;
const LINK_SECONDS = 10 * 60;

/** The session's user, as Better Auth returns it. */
const SessionUser = Schema.Struct({
  id: UserId,
  name: Schema.String,
  email: EmailAddress,
  role: Role,
  createdAt: Schema.Date,
});

/** The options that decide the database schema; `migrations/0007_team.sql` is generated from them. */
export const schemaOptions = {
  user: {
    modelName: "auth_users",
    // `input: false`: nobody sets their own role through Better Auth's routes. The sign-up hook
    // always sets it; Better Auth asks for a default before the hook runs.
    additionalFields: {
      role: { type: "string", required: true, input: false, defaultValue: "member" },
    },
  },
  session: { modelName: "auth_sessions" },
  account: { modelName: "auth_accounts" },
  verification: { modelName: "auth_verifications" },
} satisfies BetterAuthOptions;

const socialProvider = (app: OAuthApp) => ({
  clientId: app.clientId,
  clientSecret: Redacted.value(app.clientSecret),
});

const make = Effect.fn("SignIn.make")(function* (config: SignInConfig, host: SignInHost) {
  const team = yield* Team;
  const mailer = yield* Mailer;
  // Better Auth's hooks are promises; they keep the server's logger and clock.
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

  const methods: ReadonlyArray<SignInMethod> = [
    ...(Option.isSome(config.google) ? (["google"] as const) : []),
    ...(Option.isSome(config.github) ? (["github"] as const) : []),
    ...(mailer.enabled ? (["email"] as const) : []),
  ];

  const auth = betterAuth({
    appName: "auto",
    baseURL: config.publicUrl.origin,
    basePath: AUTH_PREFIX,
    secret: Redacted.value(config.secret),
    database: host.database,
    telemetry: { enabled: false },
    ...schemaOptions,
    session: {
      ...schemaOptions.session,
      expiresIn: 7 * DAY_SECONDS,
      updateAge: DAY_SECONDS,
    },
    // Linking by address is safe here: Better Auth links only when both sides verified it,
    // and no user exists with an unverified one.
    account: { ...schemaOptions.account, encryptOAuthTokens: true },
    socialProviders: {
      ...(Option.isSome(config.google) ? { google: socialProvider(config.google.value) } : {}),
      ...(Option.isSome(config.github) ? { github: socialProvider(config.github.value) } : {}),
    },
    onAPIError: { errorURL: "/" },
    plugins: mailer.enabled
      ? [
          magicLink({
            expiresIn: LINK_SECONDS,
            storeToken: "hashed",
            // An unknown address gets the same answer but no email. A failed send is only logged:
            // reporting it would tell a known address from an unknown one.
            sendMagicLink: ({ email, url }) =>
              runPromise(
                team.knows(email).pipe(
                  Effect.flatMap((known) =>
                    known ? mailer.send(signInEmail(email, url)) : Effect.void,
                  ),
                  Effect.catch((error) =>
                    Effect.logWarning(`sign-in link not sent: ${error.message}`),
                  ),
                ),
              ),
          }),
        ]
      : [],
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (!user.emailVerified) {
              throw new APIError("FORBIDDEN", {
                code: EMAIL_NOT_VERIFIED,
                message: "The provider has not verified this address.",
              });
            }
            const invitation = await runPromise(team.admit(user.email));
            if (Option.isNone(invitation)) {
              throw new APIError("FORBIDDEN", {
                code: NOT_INVITED,
                message: "This address has no invitation.",
              });
            }
            return {
              data: {
                ...user,
                name: user.name.trim() === "" ? user.email : user.name,
                role: invitation.value.role,
              },
            };
          },
          // The user exists by now, so a failure here must not fail the sign-in: the invitation
          // left behind admits nobody else and expires.
          after: (user) =>
            runPromise(
              team
                .settle(user.email)
                .pipe(
                  Effect.catch((error) =>
                    Effect.logWarning(`invitation not settled: ${error.message}`),
                  ),
                ),
            ),
        },
      },
    },
    rateLimit: { enabled: true },
    advanced: {
      cookiePrefix: "auto",
      ipAddress: { ipAddressHeaders: [host.ipHeader] },
    },
  });

  const attempt = <A>(run: () => Promise<A>): Effect.Effect<A, SignInError> =>
    Effect.tryPromise({
      try: run,
      catch: (error) => new SignInError({ message: messageOf(error) }),
    });

  // Resolved once here, so a Worker's requests never await another request's promise.
  yield* attempt(() => auth.$context).pipe(Effect.orDie);

  const requestHeaders = Effect.map(
    HttpServerRequest.HttpServerRequest,
    (request) => new Headers(request.headers),
  );
  const cookiesOf = (headers: Headers) => Cookies.fromSetCookie(headers.getSetCookie());

  const session = Effect.gen(function* () {
    const headers = yield* requestHeaders;
    const read = yield* attempt(() => auth.api.getSession({ headers, returnHeaders: true }));
    if (read.response === null) return Option.none();
    const user = yield* Schema.decodeUnknownEffect(Schema.toType(SessionUser))(
      read.response.user,
    ).pipe(Effect.mapError((error) => new SignInError({ message: error.message })));
    return Option.some({
      member: { ...user, createdAt: user.createdAt.toISOString() },
      cookies: cookiesOf(read.headers),
    });
  });

  const signOut = Effect.gen(function* () {
    const headers = yield* requestHeaders;
    const signedOut = yield* attempt(() => auth.api.signOut({ headers, returnHeaders: true }));
    return Option.some(cookiesOf(signedOut.headers));
  });

  const routes = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const incoming = yield* HttpServerRequest.toWeb(request).pipe(
      Effect.mapError((error) => new SignInError({ message: error.message })),
    );
    return HttpServerResponse.fromWeb(yield* attempt(() => auth.handler(incoming)));
  });

  return SignIn.of({
    methods,
    url: Option.some(`${config.publicUrl.origin}/`),
    routes: Option.some(routes),
    session,
    signOut,
  });
});

/** Better Auth when configured, else no user sign-in. */
export const signInLayer = (
  config: Option.Option<SignInConfig>,
  host: SignInHost,
): Layer.Layer<SignIn, never, Team | Mailer> =>
  Option.match(config, {
    onNone: () => signInOff,
    onSome: (signIn) => Layer.effect(SignIn, make(signIn, host)),
  });
