/** The deliveries page's messages and Model; the deliveries themselves are its query results. */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Delivery } from "../../../domain/Delivery.ts";
import { AutomationId, DeliveryId } from "../../../domain/Ids.ts";
import { AppRoute } from "../../routes.ts";

/** The page's props: its route, whose search holds the filter and the selected delivery. */
export const DeliveriesRoute = AppRoute.subset(["Deliveries"]);
export type DeliveriesRoute = typeof DeliveriesRoute.Type;

export const DeliveriesMessage = UiSchema.TaggedEnum({
  ChangedFilter: { automationId: Schema.NullOr(AutomationId) },
  /** A row, or null for the link back to the list. */
  PickedDelivery: { id: Schema.NullOr(DeliveryId) },
  ClickedRefresh: {},
  ClickedReplay: { id: DeliveryId },
  SucceededReplay: { delivery: Delivery },
  FailedReplay: { id: DeliveryId, reason: Schema.String },
  /** The route's selection changed under the same filter; null: none. */
  ChangedSelection: {
    delivery: Schema.NullOr(DeliveryId),
    previous: Schema.NullOr(DeliveryId),
  },
});
export type DeliveriesMessage = typeof DeliveriesMessage.Type;

export const DeliveriesModel = Schema.Struct({
  /** Why the delivery could not be replayed; shown while it is the selection. */
  replayError: Schema.NullOr(Schema.Struct({ delivery: DeliveryId, reason: Schema.String })),
});
export type DeliveriesModel = typeof DeliveriesModel.Type;
