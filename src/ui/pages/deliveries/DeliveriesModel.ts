/** The deliveries page's messages and Model. */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Automation } from "../../../domain/Automation.ts";
import { Delivery } from "../../../domain/Delivery.ts";
import { AutomationId, DeliveryId } from "../../../domain/Ids.ts";
import { Run } from "../../../domain/Run.ts";

export const DeliveriesMessage = UiSchema.TaggedEnum({
  SucceededLoadAutomations: { automations: Schema.Array(Automation) },
  FailedLoadAutomations: { reason: Schema.String },
  SucceededLoadDeliveries: {
    automationId: Schema.NullOr(AutomationId),
    deliveries: Schema.Array(Delivery),
  },
  FailedLoadDeliveries: { reason: Schema.String },
  ChangedFilter: { value: Schema.String },
  ClickedRefresh: {},
  ClickedDelivery: { id: DeliveryId },
  SucceededLoadDelivery: { delivery: Delivery, run: Schema.NullOr(Run) },
  FailedLoadDelivery: { reason: Schema.String },
  ClickedReplay: { id: DeliveryId },
  SucceededReplay: { delivery: Delivery },
  FailedReplay: { reason: Schema.String },
});
export type DeliveriesMessage = typeof DeliveriesMessage.Type;

export const DeliveriesModel = Schema.Struct({
  automations: Schema.Array(Automation),
  deliveries: Schema.Array(Delivery),
  listError: Schema.NullOr(Schema.String),
  /** Only this automation's deliveries; null lists every one. */
  filter: Schema.NullOr(AutomationId),
  selectedId: Schema.NullOr(DeliveryId),
  /** The selected delivery as last read, with the run it queued. */
  detail: Schema.NullOr(Delivery),
  detailRun: Schema.NullOr(Run),
  detailError: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
});
export type DeliveriesModel = typeof DeliveriesModel.Type;

export const initModel = (filter: AutomationId | null): DeliveriesModel => ({
  automations: [],
  deliveries: [],
  listError: null,
  filter,
  selectedId: null,
  detail: null,
  detailRun: null,
  detailError: null,
  notice: null,
});
