/** Every store contract over memory, for tests and the UI's browser tests. */
import { Layer } from "effect";
import type { Stores } from "../stores.ts";
import { memoryAutomationStore } from "./automations.ts";
import { memoryDeliveryStore } from "./deliveries.ts";
import { memoryRunLogStore } from "./runLogs.ts";
import { memoryRunStore } from "./runs.ts";
import { memorySecretStore } from "./secrets.ts";

/** Fresh memory stores each time the layer is built. */
export const memoryStores: Layer.Layer<Stores> = Layer.mergeAll(
  memoryRunStore,
  memorySecretStore,
  memoryRunLogStore,
  memoryDeliveryStore,
).pipe(Layer.provideMerge(memoryAutomationStore));
