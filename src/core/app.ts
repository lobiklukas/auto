/**
 * Layer wiring shared by every platform and the portable tests: the core
 * services over the infrastructure a platform provides (stores, the secret
 * cipher, background execution, the lease length).
 */
import { Layer } from "effect";
import { AutomationsLive } from "./automations.ts";
import { type Background, inlineBackground } from "./background.ts";
import { DeliveriesLive } from "./deliveries.ts";
import { memoryStores } from "./memory/index.ts";
import { DEFAULT_LEASE_MS, RunQueueConfig, RunQueueLive } from "./runQueue.ts";
import { RunsLive } from "./runs.ts";
import { type SecretCipher, unconfiguredSecretCipher } from "./secretCipher.ts";
import { SecretsLive } from "./secrets.ts";
import type { Stores } from "./stores.ts";
import { TriggerHandlersLive } from "./triggers/index.ts";

export type Infrastructure = Stores | SecretCipher | Background | RunQueueConfig;

const withRuns = RunsLive.pipe(Layer.provideMerge(Layer.mergeAll(AutomationsLive, SecretsLive)));

/** Automations, Secrets, Runs, RunQueue and Deliveries over any infrastructure. */
export const coreLive = Layer.mergeAll(RunQueueLive, DeliveriesLive).pipe(
  Layer.provide(TriggerHandlersLive),
  Layer.provideMerge(withRuns),
);

export type CoreServices = Layer.Success<typeof coreLive>;

/** Memory stores, inline background work and the given cipher (no key by default). */
export const memoryInfrastructure = (
  options: {
    readonly cipher?: Layer.Layer<SecretCipher>;
    readonly leaseMs?: number;
  } = {},
): Layer.Layer<Infrastructure> =>
  Layer.mergeAll(
    memoryStores,
    options.cipher ?? unconfiguredSecretCipher,
    inlineBackground,
    RunQueueConfig.layer(options.leaseMs ?? DEFAULT_LEASE_MS),
  );
