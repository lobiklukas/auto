/** Every store contract over one D1 database. */
import * as Layer from "effect/Layer";
import {
  AutomationStore,
  DeliveryStore,
  RunLogStore,
  RunStore,
  SecretStore,
  type Stores,
} from "../../../core/stores.ts";
import { makeD1AutomationStore } from "./automations.ts";
import { makeD1DeliveryStore } from "./deliveries.ts";
import { makeD1RunLogStore } from "./runLogs.ts";
import { makeD1RunStore } from "./runs.ts";
import type { D1Client } from "./query.ts";
import { makeD1SecretStore } from "./secrets.ts";

export const d1Stores = (raw: D1Client): Layer.Layer<Stores> =>
  Layer.mergeAll(
    Layer.succeed(AutomationStore, makeD1AutomationStore(raw)),
    Layer.succeed(SecretStore, makeD1SecretStore(raw)),
    Layer.succeed(RunStore, makeD1RunStore(raw)),
    Layer.succeed(RunLogStore, makeD1RunLogStore(raw)),
    Layer.succeed(DeliveryStore, makeD1DeliveryStore(raw)),
  );
