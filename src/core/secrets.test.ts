import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import { coreLive } from "./app.ts";
import { memoryInfrastructure } from "./memory/index.ts";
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
        value: Redacted.make(VALUE),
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
      expect([...revealed].map(([name, value]) => [name, Redacted.value(value)])).toEqual([
        ["API_KEY", VALUE],
      ]);
      expect((yield* secrets.get(created.id)).lastUsedAt).toBeNull();
      yield* secrets.markUsed(["API_KEY"]);
      expect((yield* secrets.get(created.id)).lastUsedAt).not.toBeNull();
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("rotates a value, keeps its last use and keeps names unique", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const created = yield* secrets.create({ name: "API_KEY", value: Redacted.make(VALUE) });
      yield* secrets.markUsed(["API_KEY"]);
      const used = (yield* secrets.get(created.id)).lastUsedAt;
      expect(used).not.toBeNull();
      const rotated = yield* secrets.update(created.id, { value: Redacted.make("rotated-value") });
      expect(rotated).toMatchObject({ name: "API_KEY", lastUsedAt: used });
      const revealed = (yield* secrets.reveal(["API_KEY"])).get("API_KEY");
      expect(revealed === undefined ? undefined : Redacted.value(revealed)).toBe("rotated-value");

      expect(
        (yield* Effect.flip(secrets.create({ name: "API_KEY", value: Redacted.make("x") })))._tag,
      ).toBe("SecretNameTaken");
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("refuses to delete a secret while an automation binds it or its trigger names it", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const automations = yield* Automations;
      const bound = yield* secrets.create({ name: "BOUND", value: Redacted.make(VALUE) });
      const token = yield* secrets.create({ name: "HOOK_TOKEN", value: Redacted.make("t0ken") });
      const webhook = yield* secrets.create({
        name: "SLACK_WEBHOOK",
        value: Redacted.make("https://hooks.slack.example/services/T/B/X"),
      });
      const automation = yield* automations.create({
        name: "uses secrets",
        repo: "examples/hello-auto",
        secrets: [{ secret: "BOUND" }],
        trigger: { kind: "http", tokenSecret: "HOOK_TOKEN" },
        notify: { secret: "SLACK_WEBHOOK", on: ["failed", "interrupted"] },
      });

      const inUse = yield* Effect.flip(secrets.remove(bound.id));
      expect(inUse).toMatchObject({ _tag: "SecretInUse", usedBy: [automation.id] });
      expect((yield* Effect.flip(secrets.remove(token.id)))._tag).toBe("SecretInUse");
      expect((yield* Effect.flip(secrets.remove(webhook.id)))._tag).toBe("SecretInUse");
      expect((yield* secrets.get(token.id)).usedBy).toEqual([automation.id]);
      expect((yield* secrets.get(webhook.id)).usedBy).toEqual([automation.id]);

      yield* automations.patch(automation.id, { secrets: [], trigger: { kind: "http" } });
      // Still bound by the notification rule; only clearing it frees the secret.
      expect((yield* Effect.flip(secrets.remove(webhook.id)))._tag).toBe("SecretInUse");
      yield* automations.patch(automation.id, { notify: null });
      yield* secrets.remove(bound.id);
      yield* secrets.remove(webhook.id);
      expect((yield* Effect.flip(secrets.get(bound.id)))._tag).toBe("SecretNotFound");
      expect((yield* Effect.flip(secrets.get(webhook.id)))._tag).toBe("SecretNotFound");
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("refuses an automation whose notification rule names an unknown secret", () =>
    Effect.gen(function* () {
      const automations = yield* Automations;
      const error = yield* Effect.flip(
        automations.create({
          name: "notify",
          repo: "examples/hello-auto",
          notify: { secret: "MISSING_WEBHOOK", on: ["failed"] },
        }),
      );
      expect(error).toMatchObject({
        _tag: "InvalidAutomation",
        message: "unknown secret: MISSING_WEBHOOK",
      });
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("fails clearly when the server has no AUTO_SECRET_KEY", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        (yield* Secrets).create({ name: "X", value: Redacted.make("y") }),
      );
      expect(error).toMatchObject({
        _tag: "SecretStorageError",
        message: "AUTO_SECRET_KEY is not set on the server",
      });
    }).pipe(Effect.provide(coreLive.pipe(Layer.provide(memoryInfrastructure())))),
  );
});
