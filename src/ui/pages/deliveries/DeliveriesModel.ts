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
  ClickedDelivery: { id: DeliveryId },
  ClickedRefresh: {},
  ClickedReplay: { id: DeliveryId },
  SucceededReplay: { delivery: Delivery },
  FailedReplay: { reason: Schema.String },
});
export type DeliveriesMessage = typeof DeliveriesMessage.Type;

export const DeliveriesModel = Schema.Struct({
  notice: Schema.NullOr(Schema.String),
  replayError: Schema.NullOr(Schema.String),
});
export type DeliveriesModel = typeof DeliveriesModel.Type;
