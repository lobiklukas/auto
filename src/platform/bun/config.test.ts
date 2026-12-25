import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Option } from "effect";
import { SelfHostedConfig } from "./config.ts";

const read = (env: Record<string, string>) =>
  Effect.gen(function* () {
    return yield* SelfHostedConfig;
  }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))), Effect.exit);

describe("SelfHostedConfig", () => {
  it.effect("listens on loopback port 8080 with data/auto.db and no public URL by default", () =>
    Effect.gen(function* () {
      const exit = yield* read({});
      expect(Exit.isSuccess(exit)).toBe(true);
      if (Exit.isFailure(exit)) return;
      expect(exit.value).toMatchObject({ host: "127.0.0.1", port: 8080, dbPath: "data/auto.db" });
      expect(Option.isNone(exit.value.server.publicUrl)).toBe(true);
    }),
  );

  it.effect("reads HOST, PORT, AUTO_DB_PATH and AUTO_PUBLIC_URL", () =>
    Effect.gen(function* () {
      const exit = yield* read({
        HOST: "0.0.0.0",
        PORT: "9000",
        AUTO_DB_PATH: "/srv/auto/data/auto.db",
        AUTO_PUBLIC_URL: "https://auto.example.com",
      });
      expect(Exit.isSuccess(exit)).toBe(true);
      if (Exit.isFailure(exit)) return;
      expect(exit.value).toMatchObject({
        host: "0.0.0.0",
        port: 9000,
        dbPath: "/srv/auto/data/auto.db",
      });
      expect(Option.map(exit.value.server.publicUrl, (url) => url.origin)).toEqual(
        Option.some("https://auto.example.com"),
      );
    }),
  );

  it.effect("refuses a malformed AUTO_PUBLIC_URL or PORT at startup", () =>
    Effect.gen(function* () {
      expect(Exit.isFailure(yield* read({ AUTO_PUBLIC_URL: "auto.example.com" }))).toBe(true);
      expect(Exit.isFailure(yield* read({ PORT: "http" }))).toBe(true);
      expect(Exit.isFailure(yield* read({ PORT: "70000" }))).toBe(true);
    }),
  );
});
