/**
 * Layer wiring shared by every platform and the portable tests: the core
 * services over the infrastructure a platform provides (stores, the secret
 * cipher, background execution, the lease length, the Sentry API, the
 * notification sender). Tests and the e2e server use `memoryInfrastructure`
 * (`./memory/index.ts`).
 */
import { Layer } from "effect";
import { AutomationsLive } from "./automations.ts";
import type { Background } from "./background.ts";
import { DeliveriesLive } from "./deliveries.ts";
import { NotificationsLive } from "./notifications.ts";
import { NotifierLive } from "./notifier.ts";
import type { NotificationSender } from "./notificationSender.ts";
import { type RunQueueConfig, RunQueueLive } from "./runQueue.ts";
import { RunsLive } from "./runs.ts";
import type { SentryApi } from "./sentryApi.ts";
import type { SecretCipher } from "./secretCipher.ts";
import { SecretsLive } from "./secrets.ts";
import type { Stores } from "./stores.ts";
import { TriggerHandlersLive } from "./triggers/index.ts";

export type Infrastructure =
  | Stores
  | SecretCipher
  | Background
  | RunQueueConfig
  | SentryApi
  | NotificationSender;

const withRuns = RunsLive.pipe(Layer.provideMerge(Layer.mergeAll(AutomationsLive, SecretsLive)));

/** Automations, Secrets, Runs, RunQueue, Deliveries, Notifier and Notifications over any infrastructure. */
export const coreLive = Layer.mergeAll(
  RunQueueLive.pipe(Layer.provideMerge(NotifierLive)),
  DeliveriesLive,
  NotificationsLive,
).pipe(Layer.provide(TriggerHandlersLive), Layer.provideMerge(withRuns));

export type CoreServices = Layer.Success<typeof coreLive>;
