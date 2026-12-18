/**
 * The server's configuration, read at the platform edge: the API tokens, the
 * secret encryption key and the lease length. An unset token or key turns that
 * feature off (open admin API, closed executor routes unless both tokens are
 * unset, no secrets) with a warning instead of failing the start.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { DEFAULT_LEASE_MS, RunQueueConfig } from "../core/runQueue.ts";
import {
  type SecretCipher,
  unconfiguredSecretCipher,
  webCryptoSecretCipher,
} from "../core/secretCipher.ts";
import { ApiAuth, makeApiAuth } from "../http/auth.ts";

/** An unset or blank secret is none; the value stays Redacted until it is compared or imported. */
const optionalSecret = (name: string): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map(Option.filter((secret) => Redacted.value(secret).trim() !== "")),
  );

/** 3 s to 1 h: a worker beats every third of it, so a shorter lease turns into a busy loop. */
const LeaseMs = Schema.Int.pipe(
  Schema.check(Schema.isBetween({ minimum: 3_000, maximum: 3_600_000 })),
);

export const ServerConfig = Config.all({
  adminToken: optionalSecret("AUTO_ADMIN_TOKEN"),
  executorToken: optionalSecret("AUTO_EXECUTOR_TOKEN"),
  secretKey: optionalSecret("AUTO_SECRET_KEY"),
  leaseMs: Config.schema(LeaseMs, "AUTO_LEASE_MS").pipe(Config.withDefault(DEFAULT_LEASE_MS)),
});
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
});

/** ApiAuth, the secret cipher and the lease length from the config; a malformed key is a defect. */
export const serverConfigLayer = (
  config: ServerConfig,
): Layer.Layer<ApiAuth | SecretCipher | RunQueueConfig> =>
  Layer.mergeAll(
    Layer.effect(ApiAuth, makeApiAuth(config)),
    Option.match(config.secretKey, {
      onNone: () => unconfiguredSecretCipher,
      onSome: (key) => webCryptoSecretCipher(key).pipe(Layer.orDie),
    }),
    RunQueueConfig.layer(config.leaseMs),
  );
