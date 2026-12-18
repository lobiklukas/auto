import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { coreLive, memoryInfrastructure } from "./app.ts";
import { Automations } from "./automations.ts";
import { Secrets } from "./secrets.ts";
import { SecretStore } from "./stores.ts";
import { testCore } from "./testing.ts";

const VALUE = "sk-live-0123456789";

describe("Secrets", () => {
  it.effect("stores only ciphertext and reveals the value again", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const created = yield* secrets.create({
        name: "API_KEY",
        value: VALUE,
        description: " key ",
      });
      expect(created).toMatchObject({
        name: "API_KEY",
        description: "key",
        lastUsedAt: null,
        usedBy: [],
      });
      expect(JSON.stringify(created)).not.toContain(VALUE);

      const stored = yield* (yield* SecretStore).get(created.id);
      expect(stored?.ciphertext).toBeDefined();
      expect(JSON.stringify(stored)).not.toContain(VALUE);

      const revealed = yield* secrets.reveal(["API_KEY", "MISSING"]);
      expect([...revealed]).toEqual([["API_KEY", VALUE]]);
      expect((yield* secrets.get(created.id)).lastUsedAt).toBeNull();
      yield* secrets.markUsed(["API_KEY"]);
      expect((yield* secrets.get(created.id)).lastUsedAt).not.toBeNull();
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("rotates a value, keeps names unique and validates input", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const created = yield* secrets.create({ name: "API_KEY", value: VALUE });
      const rotated = yield* secrets.update(created.id, { value: "rotated-value" });
      expect(rotated.name).toBe("API_KEY");
      expect((yield* secrets.reveal(["API_KEY"])).get("API_KEY")).toBe("rotated-value");

      expect((yield* Effect.flip(secrets.create({ name: "API_KEY", value: "x" })))._tag).toBe(
        "SecretNameTaken",
      );
      expect((yield* Effect.flip(secrets.create({ name: "lower", value: "x" })))._tag).toBe(
        "InvalidSecret",
      );
      expect((yield* Effect.flip(secrets.update(created.id, { value: "" })))._tag).toBe(
        "InvalidSecret",
      );
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("refuses to delete a secret while an automation binds it or its trigger names it", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const automations = yield* Automations;
      const bound = yield* secrets.create({ name: "BOUND", value: VALUE });
      const token = yield* secrets.create({ name: "HOOK_TOKEN", value: "t0ken" });
      const automation = yield* automations.create({
        name: "uses secrets",
        repo: "examples/hello-auto",
        secrets: [{ secret: "BOUND" }],
        trigger: { kind: "http", tokenSecret: "HOOK_TOKEN" },
      });

      const inUse = yield* Effect.flip(secrets.remove(bound.id));
      expect(inUse).toMatchObject({ _tag: "SecretInUse", usedBy: [automation.id] });
      expect((yield* Effect.flip(secrets.remove(token.id)))._tag).toBe("SecretInUse");
      expect((yield* secrets.get(token.id)).usedBy).toEqual([automation.id]);

      yield* automations.patch(automation.id, { secrets: [], trigger: { kind: "http" } });
      yield* secrets.remove(bound.id);
      expect((yield* Effect.flip(secrets.get(bound.id)))._tag).toBe("SecretNotFound");
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("fails clearly when the server has no AUTO_SECRET_KEY", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip((yield* Secrets).create({ name: "X", value: "y" }));
      expect(error).toMatchObject({
        _tag: "SecretStorageError",
        message: "AUTO_SECRET_KEY is not set on the server",
      });
    }).pipe(Effect.provide(coreLive.pipe(Layer.provide(memoryInfrastructure())))),
  );
});
