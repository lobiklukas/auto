import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Redacted, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import { TestClock } from "effect/testing";
import type { AutomationInput } from "../domain/Automation.ts";
import { NotificationPayload } from "../domain/Notification.ts";
import { Automations } from "./automations.ts";
import {
  NotificationSender,
  NotificationSenderError,
  NotificationSenderLive,
} from "./notificationSender.ts";
import { RunQueue } from "./runQueue.ts";
import { Runs } from "./runs.ts";
import { Secrets } from "./secrets.ts";
import { NotificationStore, SecretStore } from "./stores.ts";
import { testCore } from "./testing.ts";

const LEASE_MS = 30_000;
const WEBHOOK_URL = "https://hooks.slack.example/services/T/B/X";

/** Advances the TestClock in steps until `fiber` settles, yielding first so its sleeps are registered. */
const settle = <A, E>(fiber: Fiber.Fiber<A, E>) =>
  Effect.gen(function* () {
    for (let step = 0; step < 60 && fiber.pollUnsafe() === undefined; step += 1) {
      yield* Effect.yieldNow;
      yield* TestClock.adjust("1 second");
    }
  });

const stubSender = (failure?: string) => {
  const sent: Array<{ readonly url: string; readonly payload: NotificationPayload }> = [];
  const layer = Layer.succeed(
    NotificationSender,
    NotificationSender.of({
      send: ({ url, payload }) =>
        failure === undefined
          ? Effect.sync(() => {
              sent.push({ url: Redacted.value(url), payload });
            })
          : Effect.fail(new NotificationSenderError({ message: failure })),
    }),
  );
  return { layer, sent };
};

const setup = (
  input: Partial<AutomationInput> = {},
  options: { readonly secretValue?: string; readonly concurrency?: number } = {},
) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets;
    const created = yield* secrets.create({
      name: "SLACK_WEBHOOK",
      value: Redacted.make(options.secretValue ?? WEBHOOK_URL),
    });
    const automation = yield* (yield* Automations).create({
      name: "nightly",
      repo: "examples/hello-auto",
      concurrency: options.concurrency ?? 1,
      notify: { secret: "SLACK_WEBHOOK", on: ["failed", "interrupted"] },
      ...input,
    });
    const queued = yield* (yield* Runs).enqueue({
      automation,
      event: { name: "auto" },
      dedupeKey: null,
      deliveryId: null,
    });
    return { automation, run: queued.run, secretId: created.id };
  });

const claimFirst = Effect.gen(function* () {
  const queue = yield* RunQueue;
  const [claimed] = yield* queue.claim({ workerId: "w1", slots: 1 });
  if (claimed === undefined) return yield* Effect.die(new Error("nothing to claim"));
  return { queue, claimed };
});

const finishClaimed = (status: "failed" | "succeeded" | "cancelled", result: unknown = null) =>
  Effect.gen(function* () {
    const { queue, claimed } = yield* claimFirst;
    return yield* queue.finish(claimed.run.id, {
      workerId: "w1",
      attempt: claimed.run.attempt,
      status,
      exitCode: status === "succeeded" ? 0 : 1,
      error: status === "failed" ? "workflow exited with code 1" : null,
      result,
    });
  });

const recorded = Effect.flatMap(NotificationStore, (store) => store.list({ limit: 10 }));

describe("Notifier", () => {
  it.effect("records a sent notification carrying the run's result after a failed finish", () => {
    const sender = stubSender();
    return Effect.gen(function* () {
      const { automation, run } = yield* setup();
      const finished = yield* finishClaimed("failed", { ok: false, failed: ["lint"] });
      expect(finished.status).toBe("failed");

      const notifications = yield* recorded;
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        automationId: automation.id,
        runId: run.id,
        secret: "SLACK_WEBHOOK",
        status: "sent",
        reason: null,
      });
      expect(notifications[0]?.id).toMatch(/^ntf_/);
      expect(notifications[0]?.attemptedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

      expect(sender.sent).toHaveLength(1);
      const payload = Schema.decodeUnknownSync(NotificationPayload)(sender.sent[0]?.payload);
      expect(sender.sent[0]?.url).toBe(WEBHOOK_URL);
      expect(payload.run).toMatchObject({
        id: run.id,
        status: "failed",
        exitCode: 1,
        error: "workflow exited with code 1",
        result: { ok: false, failed: ["lint"] },
        attempt: 1,
      });
      expect(payload.text).toContain("auto: nightly failed");
      expect(payload.text).toContain(run.id);

      const secret = (yield* (yield* Secrets).list()).find((each) => each.name === "SLACK_WEBHOOK");
      expect(secret?.lastUsedAt).not.toBeNull();
    }).pipe(Effect.provide(testCore({ notificationSender: sender.layer })));
  });

  it.effect("records nothing for a succeeded or cancelled run", () => {
    const sender = stubSender();
    return Effect.gen(function* () {
      const secrets = yield* Secrets;
      yield* secrets.create({ name: "SLACK_WEBHOOK", value: Redacted.make(WEBHOOK_URL) });
      const automation = yield* (yield* Automations).create({
        name: "nightly",
        repo: "examples/hello-auto",
        concurrency: 2,
        notify: { secret: "SLACK_WEBHOOK", on: ["failed", "interrupted"] },
      });
      const runs = yield* Runs;
      for (const index of [1, 2]) {
        yield* runs.enqueue({
          automation,
          event: { index },
          dedupeKey: null,
          deliveryId: null,
        });
      }
      const queue = yield* RunQueue;
      const claimed = yield* queue.claim({ workerId: "w1", slots: 2 });
      expect(claimed).toHaveLength(2);
      const statuses = ["succeeded", "cancelled"] as const;
      for (const [index, { run }] of claimed.entries()) {
        const status = statuses[index] ?? "succeeded";
        yield* queue.finish(run.id, {
          workerId: "w1",
          attempt: run.attempt,
          status,
          exitCode: status === "succeeded" ? 0 : null,
          error: null,
          result: null,
        });
      }
      expect(yield* recorded).toEqual([]);
      expect(sender.sent).toEqual([]);
    }).pipe(Effect.provide(testCore({ notificationSender: sender.layer })));
  });

  it.effect("skips a failed run when notify is off or on does not include failed", () => {
    const sender = stubSender();
    return Effect.gen(function* () {
      yield* (yield* Secrets).create({ name: "SLACK_WEBHOOK", value: Redacted.make(WEBHOOK_URL) });
      const automations = yield* Automations;
      const off = yield* automations.create({
        name: "off",
        repo: "examples/hello-auto",
        notify: null,
      });
      const interruptedOnly = yield* automations.create({
        name: "interrupted-only",
        repo: "examples/hello-auto",
        notify: { secret: "SLACK_WEBHOOK", on: ["interrupted"] },
      });
      const runs = yield* Runs;
      for (const automation of [off, interruptedOnly]) {
        yield* runs.enqueue({ automation, event: {}, dedupeKey: null, deliveryId: null });
      }
      const queue = yield* RunQueue;
      const claimed = yield* queue.claim({ workerId: "w1", slots: 2 });
      expect(claimed).toHaveLength(2);
      for (const { run } of claimed) {
        yield* queue.finish(run.id, {
          workerId: "w1",
          attempt: run.attempt,
          status: "failed",
          exitCode: 1,
          error: "boom",
          result: null,
        });
      }
      expect(yield* recorded).toEqual([]);
      expect(sender.sent).toEqual([]);
    }).pipe(Effect.provide(testCore({ notificationSender: sender.layer })));
  });

  it.effect("notifies an interrupted run when expireLeases ends it", () => {
    const sender = stubSender();
    return Effect.gen(function* () {
      const { automation, run } = yield* setup(
        { maxAttempts: 1, notify: { secret: "SLACK_WEBHOOK", on: ["interrupted"] } },
        {},
      );
      const { queue } = yield* claimFirst;
      yield* TestClock.adjust(LEASE_MS + 1);
      const expired = yield* queue.expireLeases();
      expect(expired.interrupted.map((each) => each.id)).toEqual([run.id]);

      const notifications = yield* recorded;
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        automationId: automation.id,
        runId: run.id,
        status: "sent",
        reason: null,
      });
      expect(sender.sent).toHaveLength(1);
      const payload = Schema.decodeUnknownSync(NotificationPayload)(sender.sent[0]?.payload);
      expect(payload.run.status).toBe("interrupted");
      expect(payload.text).toContain("worker lost after 1 of 1 attempts");
    }).pipe(Effect.provide(testCore({ leaseMs: LEASE_MS, notificationSender: sender.layer })));
  });

  it.effect(
    "records a failed notification when the sender fails, and the finish still stands",
    () => {
      const sender = stubSender("notification webhook answered 500");
      return Effect.gen(function* () {
        const { automation, run } = yield* setup();
        const finished = yield* finishClaimed("failed");
        expect(finished.status).toBe("failed");
        const notifications = yield* recorded;
        expect(notifications).toHaveLength(1);
        expect(notifications[0]).toMatchObject({
          automationId: automation.id,
          runId: run.id,
          secret: "SLACK_WEBHOOK",
          status: "failed",
          reason: "notification webhook answered 500",
        });
        expect(yield* (yield* Runs).get(run.id)).toMatchObject({ status: "failed" });
      }).pipe(Effect.provide(testCore({ notificationSender: sender.layer })));
    },
  );

  it.effect("records a failed notification when the secret is not an http(s) URL", () => {
    const sender = stubSender();
    return Effect.gen(function* () {
      yield* setup({}, { secretValue: "not-a-webhook-url" });
      yield* finishClaimed("failed");
      const notifications = yield* recorded;
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        status: "failed",
        reason: "webhook URL is not http(s)",
      });
      expect(sender.sent).toEqual([]);
    }).pipe(Effect.provide(testCore({ notificationSender: sender.layer })));
  });

  it.effect("records a failed notification when the secret no longer exists", () => {
    const sender = stubSender();
    return Effect.gen(function* () {
      const { secretId } = yield* setup();
      // Bypasses the SecretInUse check, as a concurrent delete could.
      yield* (yield* SecretStore).remove(secretId);
      yield* finishClaimed("failed");
      const notifications = yield* recorded;
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        status: "failed",
        reason: "secret no longer exists: SLACK_WEBHOOK",
      });
      expect(sender.sent).toEqual([]);
    }).pipe(Effect.provide(testCore({ notificationSender: sender.layer })));
  });

  it.effect("records a safe reason when the transport fails, never the webhook URL", () => {
    const sender = NotificationSenderLive.pipe(
      Layer.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  cause: new Error(`connect ECONNREFUSED ${WEBHOOK_URL}`),
                }),
              }),
            ),
          ),
        ),
      ),
    );
    return Effect.gen(function* () {
      yield* setup();
      const fiber = yield* Effect.forkChild(finishClaimed("failed"));
      yield* settle(fiber);
      yield* Fiber.join(fiber);
      const notifications = yield* recorded;
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        status: "failed",
        reason: "cannot reach the notification webhook (TransportError)",
      });
      expect(JSON.stringify(notifications)).not.toContain("hooks.slack.example");
    }).pipe(Effect.provide(testCore({ notificationSender: sender })));
  });

  it.effect("notifies a run that fails at claim because a bound secret is gone", () => {
    const sender = stubSender();
    return Effect.gen(function* () {
      const secrets = yield* Secrets;
      yield* secrets.create({ name: "SLACK_WEBHOOK", value: Redacted.make(WEBHOOK_URL) });
      const bound = yield* secrets.create({
        name: "GH_TOKEN",
        value: Redacted.make("ghp_example"),
      });
      const automation = yield* (yield* Automations).create({
        name: "nightly",
        repo: "examples/hello-auto",
        secrets: [{ secret: "GH_TOKEN" }],
        notify: { secret: "SLACK_WEBHOOK", on: ["failed"] },
      });
      const queued = yield* (yield* Runs).enqueue({
        automation,
        event: { name: "auto" },
        dedupeKey: null,
        deliveryId: null,
      });
      // Bypasses the SecretInUse check, as a concurrent delete could.
      yield* (yield* SecretStore).remove(bound.id);

      expect(yield* (yield* RunQueue).claim({ workerId: "w1", slots: 1 })).toEqual([]);
      const failed = yield* (yield* Runs).get(queued.run.id);
      expect(failed).toMatchObject({
        status: "failed",
        error: "secret no longer exists: GH_TOKEN",
      });
      const notifications = yield* recorded;
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        automationId: automation.id,
        runId: queued.run.id,
        secret: "SLACK_WEBHOOK",
        status: "sent",
        reason: null,
      });
      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.payload.run.error).toBe("secret no longer exists: GH_TOKEN");
    }).pipe(Effect.provide(testCore({ notificationSender: sender.layer })));
  });
});
