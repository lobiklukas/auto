/**
 * Notifies an automation's webhook when a run ends `failed` or `interrupted`:
 * resolves the automation's notification rule, reveals the webhook secret and
 * POSTs the run's notification payload. Every attempt is recorded in the
 * `NotificationStore`, sent or not; `notifyRun` never fails, so it is safe to
 * run in the background.
 */
import { Context, Effect, Layer, Redacted, Result, Schema } from "effect";
import type { Automation } from "../domain/Automation.ts";
import {
  type Notification,
  type NotifyOn,
  notificationPayload,
  WebhookUrl,
} from "../domain/Notification.ts";
import type { Run } from "../domain/Run.ts";
import { mintNotificationId } from "./ids.ts";
import { NotificationSender } from "./notificationSender.ts";
import { Secrets } from "./secrets.ts";
import { AutomationStore, NotificationStore } from "./stores.ts";
import { nowIso } from "./time.ts";

export type NotifierShape = {
  /** Sends the notification for one settled failed/interrupted run, if its automation asks for it. Never fails. */
  readonly notifyRun: (run: Run) => Effect.Effect<void>;
};

export class Notifier extends Context.Service<Notifier, NotifierShape>()("auto/Notifier") {}

type Outcome = { readonly status: Notification["status"]; readonly reason: string | null };

const make = Effect.gen(function* () {
  const automations = yield* AutomationStore;
  const secrets = yield* Secrets;
  const notifications = yield* NotificationStore;
  const sender = yield* NotificationSender;

  /** The outcome of one delivery attempt; every expected failure becomes a `failed` notification's reason. */
  const deliver = Effect.fn("Notifier.deliver")(function* (
    automation: Automation,
    run: Run,
    rule: NonNullable<Automation["notify"]>,
  ) {
    const revealed = yield* secrets.reveal([rule.secret]).pipe(Effect.result);
    if (Result.isFailure(revealed)) {
      return {
        status: "failed",
        reason: `could not read secret ${rule.secret}: ${revealed.failure.message}`,
      } satisfies Outcome;
    }
    const value = revealed.success.get(rule.secret);
    if (value === undefined) {
      return {
        status: "failed",
        reason: `secret no longer exists: ${rule.secret}`,
      } satisfies Outcome;
    }
    const valid = Schema.decodeUnknownResult(WebhookUrl)(Redacted.value(value));
    if (Result.isFailure(valid)) {
      return { status: "failed", reason: valid.failure.message } satisfies Outcome;
    }
    // `lastUsedAt` is informational: a failure to write it does not stop the notification.
    yield* secrets
      .markUsed([rule.secret])
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            `could not mark notification secret ${rule.secret} used: ${error.message}`,
          ),
        ),
      );
    const sent = yield* sender
      .send({ url: Redacted.make(valid.success), payload: notificationPayload(run, automation) })
      .pipe(Effect.result);
    return Result.isFailure(sent)
      ? ({ status: "failed", reason: sent.failure.message } satisfies Outcome)
      : ({ status: "sent", reason: null } satisfies Outcome);
  });

  /** Records the notification (a store failure is logged, not fatal); returns nothing. */
  const record = Effect.fn("Notifier.record")(function* (
    automation: Automation,
    run: Run,
    secret: Notification["secret"],
    outcome: Outcome,
  ) {
    const notification: Notification = {
      id: yield* mintNotificationId,
      automationId: automation.id,
      runId: run.id,
      secret,
      status: outcome.status,
      reason: outcome.reason,
      attemptedAt: yield* nowIso,
    };
    yield* notifications
      .record(notification)
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning(`could not record notification for run ${run.id}: ${error.message}`),
        ),
      );
  });

  const attempt = Effect.fn("Notifier.attempt")(function* (run: Run, status: NotifyOn) {
    const automation = yield* automations.get(run.automationId);
    if (automation === undefined) return;
    const rule = automation.notify;
    if (rule === null) return;
    if (!rule.on.includes(status)) return;
    const outcome = yield* deliver(automation, run, rule);
    yield* record(automation, run, rule.secret, outcome);
  });

  const notifyRun = (run: Run): Effect.Effect<void> =>
    run.status === "failed" || run.status === "interrupted"
      ? attempt(run, run.status).pipe(
          Effect.catch((error) =>
            Effect.logWarning(`could not notify for run ${run.id}: ${error.message}`).pipe(
              Effect.asVoid,
            ),
          ),
          Effect.catchDefect((defect) =>
            Effect.logWarning(`could not notify for run ${run.id}`, defect).pipe(Effect.asVoid),
          ),
        )
      : Effect.void;

  return Notifier.of({ notifyRun });
});

export const NotifierLive = Layer.effect(Notifier, make);
