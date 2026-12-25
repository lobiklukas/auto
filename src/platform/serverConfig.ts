/**
 * The server's configuration, read at the platform edge: the API tokens, the
 * secret encryption key and the lease length. An unset token or key turns that
 * feature off (open admin API, closed executor routes unless both tokens are
 * unset, no secrets, no user sign-in) with a warning instead of failing the
 * start; user sign-in or email configured halfway fails it.
 */
import { Config, ConfigProvider, Effect, Layer, Option, Redacted, Schema } from "effect";
import { fetchMailer, type Mailer, type ResendConfig } from "../core/mailer.ts";
import { DEFAULT_LEASE_MS, RunQueueConfig } from "../core/runQueue.ts";
import {
  type SecretCipher,
  unconfiguredSecretCipher,
  webCryptoSecretCipher,
} from "../core/secretCipher.ts";
import { ApiAuth, makeApiAuth } from "../http/auth.ts";
import type { OAuthApp, SignInConfig } from "./signIn/betterAuth.ts";

/** An unset or blank secret is none; the value stays Redacted until it is compared or imported. */
const optionalSecret = (name: string): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map(Option.filter((secret) => Redacted.value(secret).trim() !== "")),
  );

/** 3 s to 1 h: a worker beats every third of it, so a shorter lease turns into a busy loop. */
const LeaseMs = Schema.Int.pipe(
  Schema.check(Schema.isBetween({ minimum: 3_000, maximum: 3_600_000 })),
);

const optionalText = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name)).pipe(Config.map(Option.filter((text) => text.trim() !== "")));

const invalid = (message: string): Config.Config<never> =>
  Config.fail(new ConfigProvider.SourceError({ message }));

/** Two settings that only work together: both, or none when neither is set. */
const pair = <A, B>(
  names: readonly [string, string],
  first: Config.Config<Option.Option<A>>,
  second: Config.Config<Option.Option<B>>,
): Config.Config<Option.Option<readonly [A, B]>> =>
  Config.all({ first, second }).pipe(
    Config.flatMap(({ first, second }) =>
      Option.isSome(first) !== Option.isSome(second)
        ? invalid(`${names[0]} and ${names[1]} must be set together`)
        : Config.succeed(Option.all([first, second])),
    ),
  );

const oauthApp = (provider: string): Config.Config<Option.Option<OAuthApp>> => {
  const names = [`AUTO_${provider}_CLIENT_ID`, `AUTO_${provider}_CLIENT_SECRET`] as const;
  return pair(names, optionalText(names[0]), optionalSecret(names[1])).pipe(
    Config.map(Option.map(([clientId, clientSecret]) => ({ clientId, clientSecret }))),
  );
};

const resend: Config.Config<Option.Option<ResendConfig>> = pair(
  ["AUTO_RESEND_API_KEY", "AUTO_EMAIL_FROM"],
  optionalSecret("AUTO_RESEND_API_KEY"),
  optionalText("AUTO_EMAIL_FROM"),
).pipe(Config.map(Option.map(([apiKey, from]) => ({ apiKey, from }))));

const MIN_AUTH_SECRET_CHARS = 32;

const settings = Config.all({
  adminToken: optionalSecret("AUTO_ADMIN_TOKEN"),
  executorToken: optionalSecret("AUTO_EXECUTOR_TOKEN"),
  secretKey: optionalSecret("AUTO_SECRET_KEY"),
  leaseMs: Config.schema(LeaseMs, "AUTO_LEASE_MS").pipe(Config.withDefault(DEFAULT_LEASE_MS)),
  /**
   * The origin users and hooks reach (e.g. `https://auto.example.com` behind a
   * TLS proxy); user sign-in needs it. Only the scheme and host are used: a path is ignored.
   */
  publicUrl: Config.option(Config.URL("AUTO_PUBLIC_URL")),
  /** Sends the invitations and sign-in links; none = no emails. */
  resend,
  authSecret: optionalSecret("AUTO_AUTH_SECRET"),
  google: oauthApp("GOOGLE"),
  github: oauthApp("GITHUB"),
});

/**
 * On with `AUTO_AUTH_SECRET`. It needs the admin token, which lets the first owner in and without
 * which the API would be open to everyone, and the public URL, which the providers redirect to.
 */
const signInConfig = ({
  adminToken,
  authSecret,
  publicUrl,
  google,
  github,
}: Config.Success<typeof settings>): Config.Config<Option.Option<SignInConfig>> => {
  if (Option.isNone(authSecret)) return Config.succeed(Option.none());
  if (Redacted.value(authSecret.value).length < MIN_AUTH_SECRET_CHARS) {
    return invalid(`AUTO_AUTH_SECRET must be at least ${MIN_AUTH_SECRET_CHARS} characters`);
  }
  if (Option.isNone(adminToken)) return invalid("AUTO_AUTH_SECRET needs AUTO_ADMIN_TOKEN");
  if (Option.isNone(publicUrl)) return invalid("AUTO_AUTH_SECRET needs AUTO_PUBLIC_URL");
  return Config.succeed(
    Option.some({ secret: authSecret.value, publicUrl: publicUrl.value, google, github }),
  );
};

export const ServerConfig = settings.pipe(
  Config.flatMap((all) =>
    signInConfig(all).pipe(
      Config.map((signIn) => ({
        adminToken: all.adminToken,
        executorToken: all.executorToken,
        secretKey: all.secretKey,
        leaseMs: all.leaseMs,
        publicUrl: all.publicUrl,
        resend: all.resend,
        /** User sign-in; none = only the admin token. */
        signIn,
      })),
    ),
  ),
);
export type ServerConfig = Config.Success<typeof ServerConfig>;

export const warnAboutServerConfig = Effect.fn("ServerConfig.warn")(function* (
  config: ServerConfig,
) {
  if (Option.isNone(config.adminToken)) {
    yield* Effect.logWarning("AUTO_ADMIN_TOKEN is not set: the API is open (local dev only)");
  }
  if (Option.isNone(config.executorToken)) {
    yield* Effect.logWarning(
      Option.isNone(config.adminToken)
        ? "AUTO_EXECUTOR_TOKEN is not set: any caller can act as an executor (local dev only)"
        : "AUTO_EXECUTOR_TOKEN is not set: the executor routes are closed",
    );
  }
  if (Option.isNone(config.secretKey)) {
    yield* Effect.logWarning("AUTO_SECRET_KEY is not set: secrets cannot be created or used");
  }
  if (Option.isNone(config.signIn)) {
    yield* Effect.logInfo("AUTO_AUTH_SECRET is not set: user sign-in is off");
  } else if (
    Option.isNone(config.signIn.value.google) &&
    Option.isNone(config.signIn.value.github) &&
    Option.isNone(config.resend)
  ) {
    yield* Effect.logWarning(
      "no sign-in method is set (Google, GitHub or Resend): nobody can sign in",
    );
  }
});

/** ApiAuth, the secret cipher, the mailer and the lease length from the config; a malformed key is a defect. */
export const serverConfigLayer = (
  config: ServerConfig,
): Layer.Layer<ApiAuth | SecretCipher | RunQueueConfig | Mailer> =>
  Layer.mergeAll(
    Layer.effect(ApiAuth, makeApiAuth(config)),
    Option.match(config.secretKey, {
      onNone: () => unconfiguredSecretCipher,
      onSome: (key) => webCryptoSecretCipher(key).pipe(Layer.orDie),
    }),
    RunQueueConfig.layer(config.leaseMs),
    fetchMailer(config.resend),
  );
