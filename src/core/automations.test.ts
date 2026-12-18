import { describe, expect, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import type { AutomationInput } from "../domain/Automation.ts";
import { Automations } from "./automations.ts";
import { Runs } from "./runs.ts";
import { Secrets } from "./secrets.ts";
import { testCore } from "./testing.ts";

const base: AutomationInput = { name: "hello", repo: "examples/hello-auto" };

const invalid = (input: AutomationInput) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip((yield* Automations).create(input));
    expect(error._tag).toBe("InvalidAutomation");
    return error._tag === "InvalidAutomation" ? error.message : "";
  });

describe("Automations", () => {
  it.effect("applies the defaults of the contract", () =>
    Effect.gen(function* () {
      const created = yield* (yield* Automations).create({ ...base, ref: "" });
      expect(created).toMatchObject({
        ref: null,
        autoDir: ".auto",
        env: [],
        secrets: [],
        trigger: { kind: "http" },
        concurrency: 1,
        maxAttempts: 3,
        dedupe: "active",
        enabled: true,
      });
      expect(created.updatedAt).toBe(created.createdAt);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("validates secret bindings against the secrets and the plain env", () =>
    Effect.gen(function* () {
      yield* (yield* Secrets).create({ name: "GH_TOKEN", value: Redacted.make("v") });
      yield* (yield* Secrets).create({ name: "OTHER", value: Redacted.make("v") });

      expect(yield* invalid({ ...base, secrets: [{ secret: "NOPE" }] })).toBe(
        "unknown secret: NOPE",
      );
      expect(
        yield* invalid({
          ...base,
          secrets: [{ secret: "GH_TOKEN" }, { secret: "OTHER", env: "GH_TOKEN" }],
        }),
      ).toBe('two secret bindings set the env variable "GH_TOKEN"');
      expect(
        yield* invalid({
          ...base,
          env: [{ key: "TOKEN", value: "plain" }],
          secrets: [{ secret: "GH_TOKEN", env: "TOKEN" }],
        }),
      ).toBe('secret env name "TOKEN" is also a plain env variable');
      expect(yield* invalid({ ...base, trigger: { kind: "http", tokenSecret: "MISSING" } })).toBe(
        "unknown secret: MISSING",
      );

      const ok = yield* (yield* Automations).create({
        ...base,
        secrets: [{ secret: "GH_TOKEN", env: "GITHUB_TOKEN" }, { secret: "OTHER" }],
      });
      expect(ok.secrets).toEqual([
        { secret: "GH_TOKEN", env: "GITHUB_TOKEN" },
        { secret: "OTHER" },
      ]);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("rejects an env variable declared twice", () =>
    Effect.gen(function* () {
      expect(
        yield* invalid({
          ...base,
          env: [
            { key: "A", value: "1" },
            { key: "A", value: "2" },
          ],
        }),
      ).toBe('env variable "A" is declared twice');
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("patches with PATCH semantics and validates the result as a whole", () =>
    Effect.gen(function* () {
      const automations = yield* Automations;
      const created = yield* automations.create({
        ...base,
        ref: "main",
        env: [{ key: "A", value: "1" }],
      });
      const patched = yield* automations.patch(created.id, {
        ref: null,
        env: [{ key: "B", value: "2" }],
        enabled: false,
      });
      expect(patched).toMatchObject({
        name: "hello",
        ref: null,
        env: [{ key: "B", value: "2" }],
        enabled: false,
      });
      // The patched env alone is fine; with the kept bindings it is not.
      yield* (yield* Secrets).create({ name: "B", value: Redacted.make("v") });
      const bound = yield* automations.patch(created.id, { secrets: [{ secret: "B", env: "C" }] });
      expect(bound.secrets).toEqual([{ secret: "B", env: "C" }]);
      const clash = yield* Effect.flip(
        automations.patch(created.id, { env: [{ key: "C", value: "3" }] }),
      );
      expect(clash).toMatchObject({
        _tag: "InvalidAutomation",
        message: 'secret env name "C" is also a plain env variable',
      });
      expect(yield* automations.get(created.id)).toEqual(bound);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("cancels its queued runs when deleted", () =>
    Effect.gen(function* () {
      const automations = yield* Automations;
      const runs = yield* Runs;
      const created = yield* automations.create(base);
      const { run } = yield* runs.enqueue({
        automation: created,
        event: {},
        dedupeKey: null,
        deliveryId: null,
      });
      yield* automations.remove(created.id);
      expect((yield* runs.get(run.id)).status).toBe("cancelled");
      // A hook that loaded the automation before the delete cannot queue a run after it.
      const late = yield* Effect.flip(
        runs.enqueue({ automation: created, event: {}, dedupeKey: null, deliveryId: null }),
      );
      expect(late).toMatchObject({ _tag: "AutomationNotFound", id: created.id });
      expect((yield* Effect.flip(automations.get(created.id)))._tag).toBe("AutomationNotFound");
      expect((yield* Effect.flip(automations.remove(created.id)))._tag).toBe("AutomationNotFound");
    }).pipe(Effect.provide(testCore())),
  );
});
