/** Every store contract over memory, and the whole infrastructure over it, for tests and the UI's browser tests. */
import { Layer } from "effect";
import type { Infrastructure } from "../app.ts";
import { inlineBackground } from "../background.ts";
import { type Mailer, mailerOff } from "../mailer.ts";
import { type NotificationSender, unavailableNotificationSender } from "../notificationSender.ts";
import { DEFAULT_LEASE_MS, RunQueueConfig } from "../runQueue.ts";
import { type SecretCipher, unconfiguredSecretCipher } from "../secretCipher.ts";
import { type SentryApi, unavailableSentryApi } from "../sentryApi.ts";
import type { Stores } from "../stores.ts";
import { memoryAutomationStore } from "./automations.ts";
import { memoryDeliveryStore } from "./deliveries.ts";
import { memoryNotificationStore } from "./notifications.ts";
import { memoryRunLogStore } from "./runLogs.ts";
import { memoryRunSpanStore } from "./runSpans.ts";
import { memoryRunStore } from "./runs.ts";
import { memoryScheduleStore } from "./schedule.ts";
import { memorySecretStore } from "./secrets.ts";
import { MemoryTables } from "./tables.ts";
import { memoryTeamStore } from "./team.ts";

/** Fresh memory stores each time the layer is built. */
export const memoryStores: Layer.Layer<Stores> = Layer.mergeAll(
  memoryAutomationStore,
  memoryRunStore,
  memoryRunLogStore,
  memoryRunSpanStore,
  memorySecretStore,
  memoryDeliveryStore,
  memoryNotificationStore,
  memoryScheduleStore,
  memoryTeamStore(),
).pipe(Layer.provide(MemoryTables.layer));

/**
 * Memory stores, inline background work, the given cipher (no key by default),
 * the given Sentry API (none by default: every call fails), the given
 * notification sender (none by default: every send fails) and the given mailer (off by default).
 */
export const memoryInfrastructure = (
  options: {
    readonly cipher?: Layer.Layer<SecretCipher>;
    readonly leaseMs?: number;
    readonly sentryApi?: Layer.Layer<SentryApi>;
    readonly notificationSender?: Layer.Layer<NotificationSender>;
    readonly mailer?: Layer.Layer<Mailer>;
  } = {},
): Layer.Layer<Infrastructure> =>
  Layer.mergeAll(
    memoryStores,
    options.cipher ?? unconfiguredSecretCipher,
    inlineBackground,
    RunQueueConfig.layer(options.leaseMs ?? DEFAULT_LEASE_MS),
    options.sentryApi ?? unavailableSentryApi,
    options.notificationSender ?? unavailableNotificationSender,
    options.mailer ?? mailerOff,
  );
