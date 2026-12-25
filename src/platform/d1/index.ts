/** Every store contract over one D1 database. */
import { Layer } from "effect";
import {
  AutomationStore,
  DeliveryStore,
  NotificationStore,
  RunLogStore,
  RunSpanStore,
  RunStore,
  ScheduleStore,
  SecretStore,
  type Stores,
  TeamStore,
} from "../../core/stores.ts";
import { makeD1AutomationStore } from "./automations.ts";
import { makeD1DeliveryStore } from "./deliveries.ts";
import { makeD1NotificationStore } from "./notifications.ts";
import { makeD1RunLogStore } from "./runLogs.ts";
import { makeD1RunSpanStore } from "./runSpans.ts";
import { makeD1RunStore } from "./runs.ts";
import type { D1Client } from "./query.ts";
import { makeD1ScheduleStore } from "./schedule.ts";
import { makeD1SecretStore } from "./secrets.ts";
import { makeD1TeamStore } from "./team.ts";

export const d1Stores = (raw: D1Client): Layer.Layer<Stores> =>
  Layer.mergeAll(
    Layer.succeed(AutomationStore, makeD1AutomationStore(raw)),
    Layer.succeed(SecretStore, makeD1SecretStore(raw)),
    Layer.succeed(RunStore, makeD1RunStore(raw)),
    Layer.succeed(RunLogStore, makeD1RunLogStore(raw)),
    Layer.succeed(RunSpanStore, makeD1RunSpanStore(raw)),
    Layer.succeed(DeliveryStore, makeD1DeliveryStore(raw)),
    Layer.succeed(NotificationStore, makeD1NotificationStore(raw)),
    Layer.succeed(ScheduleStore, makeD1ScheduleStore(raw)),
    Layer.succeed(TeamStore, makeD1TeamStore(raw)),
  );
