import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import type { AutomationInput } from "../domain/Automation.ts";
import { DeliveryStorageError } from "../domain/Delivery.ts";
import { RunStorageError } from "../domain/Run.ts";
import { Automations } from "./automations.ts";
import { Deliveries, DeliveriesLive } from "./deliveries.ts";
import { Runs } from "./runs.ts";
import { Secrets } from "./secrets.ts";
import { AutomationStore, DeliveryStore } from "./stores.ts";
import { testCore } from "./testing.ts";
import { Evaluation, type HookRequest, TriggerHandlers } from "./triggers/handler.ts";
import { TriggerHandlersLive } from "./triggers/index.ts";
import { makeScheduleTriggerHandler } from "./triggers/schedule.ts";
import { makeSentryTriggerHandler } from "./triggers/sentry.ts";

const request = (overrides: Partial<HookRequest> = {}): HookRequest => ({
  headers: { "content-type": "application/json", "user-agent": "curl", cookie: "dropped" },
  query: {},
  rawBody: JSON.stringify({ name: "auto" }),
  ...overrides,
});

const core = testCore();

/** Deliveries whose http evaluation first deletes the automation, as a concurrent DELETE could. */
const deletingDeliveries = Layer.fresh(DeliveriesLive).pipe(
  Layer.provide(
    Layer.effect(
      TriggerHandlers,
      Effect.gen(function* () {
        const store = yield* AutomationStore;
        return TriggerHandlers.of({
          http: {
            evaluation: "sync",
            verify: () => Effect.void,
            evaluate: ({ automation, delivery }) =>
              store
                .remove({ id: automation.id, finishedAt: delivery.receivedAt })
                .pipe(
                  Effect.orDie,
                  Effect.as(Evaluation.Accept({ event: delivery.body, dedupeKey: null })),
                ),
          },
          sentry: yield* makeSentryTriggerHandler,
          schedule: yield* makeScheduleTriggerHandler,
        });
      }),
    ),
  ),
  Layer.provide(core),
);

/** The core over shared stores (`core` is built once), with `deletingDeliveries` replacing Deliveries. */
const deletedWhileEvaluating = Layer.merge(core, deletingDeliveries);

/** The core with Deliveries over a Runs whose enqueue fails, as a storage outage would. */
const enqueueFailing = Layer.merge(
  core,
  Layer.fresh(DeliveriesLive).pipe(
    Layer.provide(
      Layer.effect(
        Runs,
        Effect.map(Runs, (runs) =>
          Runs.of({
            ...runs,
            enqueue: () => Effect.fail(new RunStorageError({ message: "disk full" })),
          }),
        ),
      ),
    ),
    Layer.provide(TriggerHandlersLive),
    Layer.provide(core),
  ),
);

/** The core with Deliveries over a DeliveryStore whose updates fail, after the pending insert went through. */
const deliveryUpdateFailing = Layer.merge(
  core,
  Layer.fresh(DeliveriesLive).pipe(
    Layer.provide(
      Layer.effect(
        DeliveryStore,
        Effect.map(DeliveryStore, (store) =>
          DeliveryStore.of({
            ...store,
            update: () => Effect.fail(new DeliveryStorageError({ message: "disk full" })),
          }),
        ),
      ),
    ),
    Layer.provide(TriggerHandlersLive),
    Layer.provide(core),
  ),
);

const setup = (input: Partial<AutomationInput> = {}) =>
  Effect.gen(function* () {
    const automation = yield* (yield* Automations).create({
      name: "hook",
      repo: "examples/hello-auto",
      ...input,
    });
    const deliveries = yield* Deliveries;
    const receive = (hook: HookRequest = request()) =>
      deliveries.receive({ automationId: automation.id, request: hook });
    return { automation, deliveries, receive };
  });

describe("Deliveries", () => {
  it.effect("records an http delivery, queues its run and keeps only allowlisted headers", () =>
    Effect.gen(function* () {
      const { automation, deliveries, receive } = yield* setup();
      const { delivery, run } = yield* receive();
      expect(delivery).toMatchObject({
        automationId: automation.id,
        source: "http",
        status: "accepted",
        reason: null,
        headers: { "content-type": "application/json", "user-agent": "curl" },
        body: { name: "auto" },
        event: { name: "auto" },
        dedupeKey: null,
        runId: run?.id,
      });
      expect(run).toMatchObject({
        status: "queued",
        deliveryId: delivery.id,
        event: { name: "auto" },
      });
      expect(yield* deliveries.get(delivery.id)).toEqual(delivery);
      expect((yield* receive(request({ rawBody: "" }))).delivery.body).toEqual({});
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("checks the http token and records a rejected delivery without its body", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const secret = yield* secrets.create({ name: "HOOK_TOKEN", value: Redacted.make("letmein") });
      const { deliveries, receive } = yield* setup({
        trigger: { kind: "http", tokenSecret: "HOOK_TOKEN" },
      });

      const missing = yield* Effect.flip(receive());
      expect(missing).toMatchObject({ _tag: "HookRejected", message: "token required" });
      const wrong = yield* Effect.flip(receive(request({ query: { token: "nope" } })));
      expect(wrong).toMatchObject({ _tag: "HookRejected", message: "invalid token" });
      const rejected = yield* deliveries.list({ status: "rejected" });
      expect(rejected.map((delivery) => delivery.reason).sort()).toEqual([
        "invalid token (body of 15 bytes not stored)",
        "token required (body of 15 bytes not stored)",
      ]);
      expect(rejected.every((delivery) => delivery.body === null && delivery.runId === null)).toBe(
        true,
      );
      // Only a matching token counts as a use of the secret.
      expect((yield* secrets.get(secret.id)).lastUsedAt).toBeNull();

      const byQuery = yield* receive(request({ query: { token: "letmein" } }));
      expect(byQuery.delivery.status).toBe("accepted");
      const byHeader = yield* receive(request({ headers: { "x-auto-token": "letmein" } }));
      expect(byHeader.run).not.toBeNull();
      expect((yield* secrets.get(secret.id)).lastUsedAt).not.toBeNull();
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("refuses a hook for a schedule automation and records it rejected", () =>
    Effect.gen(function* () {
      const { automation, deliveries, receive } = yield* setup({
        trigger: { kind: "schedule", cron: "0 3 * * *" },
      });
      const error = yield* Effect.flip(receive());
      expect(error).toMatchObject({
        _tag: "HookRejected",
        message: "this automation runs on a schedule, not a hook",
      });
      const [rejected] = yield* deliveries.list({ automationId: automation.id, limit: 5 });
      expect(rejected).toMatchObject({
        source: "schedule",
        status: "rejected",
        body: null,
        runId: null,
      });
      expect(rejected?.reason).toContain("this automation runs on a schedule, not a hook");
      expect(yield* (yield* Runs).list({})).toEqual([]);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("ignores deliveries of a disabled automation and rejects non-JSON bodies", () =>
    Effect.gen(function* () {
      const disabled = yield* setup({ enabled: false });
      const { delivery, run } = yield* disabled.receive();
      expect(delivery).toMatchObject({ status: "ignored", reason: "automation is disabled" });
      expect(run).toBeNull();

      const enabled = yield* setup();
      const error = yield* Effect.flip(enabled.receive(request({ rawBody: "{not json" })));
      expect(error._tag).toBe("InvalidHookBody");
      const [rejected] = yield* enabled.deliveries.list({
        automationId: enabled.automation.id,
        limit: 5,
      });
      expect(rejected?.reason).toBe("body is not valid JSON (body of 9 bytes not stored)");
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("ignores a delivery whose automation is deleted before its run is queued", () =>
    Effect.gen(function* () {
      const { deliveries, receive } = yield* setup();
      const { delivery, run } = yield* receive();
      expect(run).toBeNull();
      expect(delivery).toMatchObject({
        status: "ignored",
        reason: "automation was deleted",
        runId: null,
      });
      expect(yield* deliveries.get(delivery.id)).toEqual(delivery);
      expect(yield* (yield* Runs).list({})).toEqual([]);
    }).pipe(Effect.provide(deletedWhileEvaluating)),
  );

  it.effect("records a delivery failed (replayable) when its run cannot be queued", () =>
    Effect.gen(function* () {
      const { deliveries, receive } = yield* setup();
      const error = yield* Effect.flip(receive());
      expect(error).toMatchObject({ _tag: "RunStorageError", message: "disk full" });
      const [delivery] = yield* deliveries.list({});
      expect(delivery).toMatchObject({ status: "failed", reason: "disk full", runId: null });
      expect(delivery?.evaluatedAt).not.toBeNull();
    }).pipe(Effect.provide(enqueueFailing)),
  );

  it.effect("answers with the queued run when only recording the delivery's outcome fails", () =>
    Effect.gen(function* () {
      const { deliveries, receive } = yield* setup();
      const { delivery, run } = yield* receive();
      expect(delivery).toMatchObject({ status: "accepted", runId: run?.id });
      expect(run).toMatchObject({ status: "queued", deliveryId: delivery.id });
      expect(yield* (yield* Runs).list({})).toHaveLength(1);
      // The stored delivery keeps its pending state; the run still points to it.
      expect(yield* deliveries.get(delivery.id)).toMatchObject({ status: "pending", runId: null });
    }).pipe(Effect.provide(deliveryUpdateFailing)),
  );

  it.effect("replays a delivery from its stored body as a new delivery and run", () =>
    Effect.gen(function* () {
      const { deliveries, receive } = yield* setup({ dedupe: "none" });
      const original = yield* receive();
      const replayed = yield* deliveries.replay(original.delivery.id);
      expect(replayed.id).not.toBe(original.delivery.id);
      expect(replayed).toMatchObject({ status: "accepted", body: { name: "auto" } });
      expect(replayed.runId).not.toBe(original.run?.id);
      expect((yield* (yield* Runs).list({})).length).toBe(2);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("runs an automation manually past its trigger, deduplicating by the key given", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      yield* secrets.create({ name: "SENTRY_CLIENT_SECRET", value: Redacted.make("c") });
      yield* secrets.create({ name: "SENTRY_AUTH_TOKEN", value: Redacted.make("t") });
      const { automation, deliveries } = yield* setup({
        trigger: {
          kind: "sentry",
          clientSecret: "SENTRY_CLIENT_SECRET",
          authToken: "SENTRY_AUTH_TOKEN",
          filters: { on: ["created"], levels: [] },
        },
      });
      const event = { issue: "PAT-CM-C" };
      const first = yield* deliveries.runManually(automation.id, {
        event,
        dedupeKey: "sentry:7904415565",
      });
      expect(first.delivery).toMatchObject({
        source: "manual",
        status: "accepted",
        reason: null,
        headers: {},
        body: event,
        event,
        dedupeKey: "sentry:7904415565",
        runId: first.run?.id,
      });
      expect(first.run).toMatchObject({ status: "queued", event, dedupeKey: "sentry:7904415565" });

      const again = yield* deliveries.runManually(automation.id, {
        event,
        dedupeKey: "sentry:7904415565",
      });
      expect(again.delivery).toMatchObject({
        status: "accepted",
        reason: `duplicate of ${first.run?.id}`,
        runId: first.run?.id,
      });
      const keyless = yield* deliveries.runManually(automation.id, { event });
      expect(keyless.delivery.dedupeKey).toBeNull();
      expect(keyless.run?.id).not.toBe(first.run?.id);

      const replayed = yield* deliveries.replay(first.delivery.id);
      expect(replayed).toMatchObject({
        source: "manual",
        status: "accepted",
        dedupeKey: "sentry:7904415565",
        runId: first.run?.id,
      });
    }).pipe(Effect.provide(testCore())),
  );

  it.effect(
    "records a manual run of a disabled automation as ignored, and of none as not found",
    () =>
      Effect.gen(function* () {
        const { automation, deliveries } = yield* setup({ enabled: false });
        const response = yield* deliveries.runManually(automation.id, { event: {} });
        expect(response).toMatchObject({
          delivery: { source: "manual", status: "ignored", reason: "automation is disabled" },
          run: null,
        });
        yield* (yield* Automations).remove(automation.id);
        const missing = yield* Effect.flip(deliveries.runManually(automation.id, { event: {} }));
        expect(missing._tag).toBe("AutomationNotFound");
      }).pipe(Effect.provide(testCore())),
  );
});
