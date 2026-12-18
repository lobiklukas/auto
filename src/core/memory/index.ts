/** Every store contract over memory, and the whole infrastructure over it, for tests and the UI's browser tests. */
import { Layer } from "effect";
import type { Infrastructure } from "../app.ts";
import { inlineBackground } from "../background.ts";
import { DEFAULT_LEASE_MS, RunQueueConfig } from "../runQueue.ts";
import { type SecretCipher, unconfiguredSecretCipher } from "../secretCipher.ts";
import { type SentryApi, unavailableSentryApi } from "../sentryApi.ts";
import type { Stores } from "../stores.ts";
import { memoryAutomationStore } from "./automations.ts";
import { memoryDeliveryStore } from "./deliveries.ts";
import { memoryRunLogStore } from "./runLogs.ts";
import { memoryRunStore } from "./runs.ts";
import { memorySecretStore } from "./secrets.ts";
import { MemoryTables } from "./tables.ts";

/** Fresh memory stores each time the layer is built. */
export const memoryStores: Layer.Layer<Stores> = Layer.mergeAll(
  memoryAutomationStore,
  memoryRunStore,
  memoryRunLogStore,
  memorySecretStore,
  memoryDeliveryStore,
).pipe(Layer.provide(MemoryTables.layer));

/**
 * Memory stores, inline background work, the given cipher (no key by default)
 * and the given Sentry API (none by default: every call fails).
 */
export const memoryInfrastructure = (
  options: {
    readonly cipher?: Layer.Layer<SecretCipher>;
    readonly leaseMs?: number;
    readonly sentryApi?: Layer.Layer<SentryApi>;
  } = {},
): Layer.Layer<Infrastructure> =>
  Layer.mergeAll(
    memoryStores,
    options.cipher ?? unconfiguredSecretCipher,
    inlineBackground,
    RunQueueConfig.layer(options.leaseMs ?? DEFAULT_LEASE_MS),
    options.sentryApi ?? unavailableSentryApi,
  );
