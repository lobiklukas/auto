import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Option } from "effect";
import { DEFAULT_LEASE_MS } from "../core/runQueue.ts";
import { ServerConfig } from "./serverConfig.ts";

const read = (env: Record<string, string>) =>
  Effect.gen(function* () {
    return yield* ServerConfig;
  }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))));

const leaseMs = (env: Record<string, string>) =>
  read(env).pipe(
    Effect.map((config) => config.leaseMs),
    Effect.exit,
  );

const signInEnv = {
  AUTO_ADMIN_TOKEN: "admin",
  AUTO_PUBLIC_URL: "https://auto.example.com",
  AUTO_AUTH_SECRET: "a-test-secret-of-at-least-32-characters",
};

describe("ServerConfig", () => {
  it.effect(
    "reads AUTO_LEASE_MS within 3 s..1 h, and refuses a lease out of range at startup",
    () =>
      Effect.gen(function* () {
        expect(yield* leaseMs({})).toEqual(Exit.succeed(DEFAULT_LEASE_MS));
        expect(yield* leaseMs({ AUTO_LEASE_MS: "30000" })).toEqual(Exit.succeed(30_000));
        for (const bad of ["0", "5", "3600001", "1.5"]) {
          expect(Exit.isFailure(yield* leaseMs({ AUTO_LEASE_MS: bad }))).toBe(true);
        }
      }),
  );

  it.effect("turns user sign-in on with AUTO_AUTH_SECRET, and refuses a half-configured one", () =>
    Effect.gen(function* () {
      expect(Option.isNone((yield* read({})).signIn)).toBe(true);
      const on = yield* read({
        ...signInEnv,
        AUTO_GITHUB_CLIENT_ID: "app",
        AUTO_GITHUB_CLIENT_SECRET: "shh",
        AUTO_GOOGLE_CLIENT_ID: "",
      });
      const signIn = Option.getOrThrow(on.signIn);
      expect(Option.map(signIn.github, (app) => app.clientId)).toEqual(Option.some("app"));
      expect(Option.isNone(signIn.google)).toBe(true);

      const { AUTO_ADMIN_TOKEN: _token, ...noAdmin } = signInEnv;
      const { AUTO_PUBLIC_URL: _url, ...noUrl } = signInEnv;
      for (const [env, message] of [
        [noAdmin, "AUTO_AUTH_SECRET needs AUTO_ADMIN_TOKEN"],
        [noUrl, "AUTO_AUTH_SECRET needs AUTO_PUBLIC_URL"],
        [{ ...signInEnv, AUTO_AUTH_SECRET: "short" }, "at least 32 characters"],
        [{ ...signInEnv, AUTO_GOOGLE_CLIENT_ID: "app" }, "must be set together"],
        [{ AUTO_RESEND_API_KEY: "re_1" }, "must be set together"],
      ] as const) {
        const error = yield* Effect.flip(read(env));
        expect(error.message).toContain(message);
      }
    }),
  );
});
