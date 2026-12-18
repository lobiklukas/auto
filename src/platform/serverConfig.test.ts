import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Exit } from "effect";
import { DEFAULT_LEASE_MS } from "../core/runQueue.ts";
import { ServerConfig } from "./serverConfig.ts";

const leaseMs = (env: Record<string, string>) =>
  Effect.gen(function* () {
    return (yield* ServerConfig).leaseMs;
  }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))), Effect.exit);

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
});
