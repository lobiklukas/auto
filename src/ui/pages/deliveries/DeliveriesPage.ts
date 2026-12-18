/**
 * What came in to the hooks: the deliveries (of one automation, or all) with
 * their status and reason, a delivery's detail (headers, body, the event it
 * handed to its run, the run), and replay.
 */
import { Layer, Option, Schema } from "effect";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { AutomationId } from "../../../domain/Ids.ts";
import {
  LoadDeliveries,
  LoadDelivery,
  LoadDeliveryAutomations,
  ReplayDelivery,
} from "./commands.ts";
import { DeliveriesMessage, DeliveriesModel, initModel } from "./DeliveriesModel.ts";
import { DeliveriesView } from "./deliveryViews.ts";

/** The page as defined, requiring its Commands. Tests resolve them by hand. */
export const DeliveriesPageNoDeps = Html.component({
  name: "DeliveriesPage",
  /** The automation to show first (the `automation` search param). */
  props: Schema.Struct({ automationId: Schema.NullOr(AutomationId) }),
  model: DeliveriesModel,
  message: DeliveriesMessage,
}).make({
  init: ($) =>
    $.set(initModel($.props.automationId)).run(
      LoadDeliveryAutomations.make(),
      LoadDeliveries.make({ automationId: $.props.automationId }),
    ),
  update: {
    SucceededLoadAutomations: ($, { automations }) => $.evolve({ automations }),
    FailedLoadAutomations: ($, { reason }) => $.evolve({ listError: reason }),
    // An answer for a filter left meanwhile is dropped.
    SucceededLoadDeliveries: ($, { automationId, deliveries }) =>
      automationId === $.model.filter ? $.evolve({ deliveries, listError: null }) : $.model,
    FailedLoadDeliveries: ($, { reason }) => $.evolve({ listError: reason }),
    ChangedFilter: ($, { value }) => {
      const filter = Option.getOrNull(Schema.decodeUnknownOption(AutomationId)(value));
      if (filter === $.model.filter) return $.model;
      return $.evolve({ filter, listError: null }).run(
        LoadDeliveries.make({ automationId: filter }),
      );
    },
    ClickedRefresh: ($) => {
      const refreshed = $.evolve({ listError: null, notice: null }).run(
        LoadDeliveries.make({ automationId: $.model.filter }),
      );
      const selected = $.model.selectedId;
      return selected === null ? refreshed : refreshed.run(LoadDelivery.make({ id: selected }));
    },
    ClickedDelivery: ($, { id }) =>
      $.evolve({ selectedId: id, detail: null, detailRun: null, detailError: null }).run(
        LoadDelivery.make({ id }),
      ),
    SucceededLoadDelivery: ($, { delivery, run }) =>
      delivery.id === $.model.selectedId
        ? $.evolve({ detail: delivery, detailRun: run, detailError: null })
        : $.model,
    FailedLoadDelivery: ($, { reason }) => $.evolve({ detailError: reason }),
    ClickedReplay: ($, { id }) =>
      $.evolve({ detailError: null, notice: null }).run(ReplayDelivery.make({ id })),
    SucceededReplay: ($, { delivery }) =>
      $.evolve({
        selectedId: delivery.id,
        detail: delivery,
        detailRun: null,
        notice: `Replayed as ${delivery.id}: ${delivery.status}.`,
      }).run(
        LoadDelivery.make({ id: delivery.id }),
        LoadDeliveries.make({ automationId: $.model.filter }),
      ),
    FailedReplay: ($, { reason }) => $.evolve({ detailError: reason }),
  },
  head: () => [Head.title("Deliveries")],
  view: DeliveriesView,
});

/** The page with its Commands provided; they need `AutoClient`. */
export const DeliveriesPage = DeliveriesPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      LoadDeliveryAutomations.layer,
      LoadDeliveries.layer,
      LoadDelivery.layer,
      ReplayDelivery.layer,
    ),
  ),
);
