/**
 * What came in to the hooks: the deliveries (of one automation, or all) with
 * their status and reason, a delivery's detail (headers, body, the event it
 * handed to its run, the run), and replay. The filter and the selected
 * delivery are the route's search, so a link or a reload shows the same.
 */
import { Layer, Schema } from "effect";
import { Command, Component, Head, Router } from "effect/ui";
import { Html } from "effect/ui/html";
import { REFRESH_BUDGET } from "@/components/ListDetailSection";
import { ListAutomations } from "../../automations/ListAutomations.ts";
import { GetDelivery } from "../../deliveries/GetDelivery.ts";
import { ListDeliveries, RefreshDeliveries } from "../../deliveries/ListDeliveries.ts";
import { AppRoute } from "../../routes.ts";
import { ReplayDelivery } from "./commands.ts";
import { DeliveriesMessage, DeliveriesModel, DeliveriesRoute } from "./DeliveriesModel.ts";
import { DeliveriesView } from "./deliveryViews.ts";

/** The page as defined, requiring its Commands and queries. Tests resolve them by hand. */
export const DeliveriesPageNoDeps = Html.component({
  name: "DeliveriesPage",
  props: Schema.Struct({ route: DeliveriesRoute }),
  model: DeliveriesModel,
  message: DeliveriesMessage,
  queries: {
    /** For the filter, and to name each delivery's automation. */
    automations: { query: ListAutomations, args: () => ({}) },
    deliveries: {
      query: ListDeliveries,
      args: ({ props }) => ({ automationId: props.route.search.automation ?? null }),
    },
    delivery: {
      query: GetDelivery,
      // Another delivery's detail would offer its Replay under this selection.
      dropPrevious: true,
      args: ({ props }) => {
        const id = props.route.search.delivery;
        return id === undefined ? undefined : { id };
      },
    },
  },
}).make({
  init: () => ({ notice: null, replayError: null }),
  update: {
    ChangedFilter: ($, { automationId }) =>
      $.evolve({ notice: null }).run(
        Router.patchSearch(AppRoute, $.props.route, {
          automation: automationId ?? undefined,
          delivery: undefined,
        }).pipe(Command.asNoop),
      ),
    ClickedRefresh: ($) =>
      $.evolve({ notice: null }).run(
        RefreshDeliveries.make().pipe(Command.afterRefetch(REFRESH_BUDGET)),
      ),
    ClickedReplay: ($, { id }) =>
      $.evolve({ notice: null, replayError: null }).run(ReplayDelivery.make({ id })),
    SucceededReplay: ($, { delivery }) =>
      $.evolve({ notice: `Replayed as ${delivery.id}: ${delivery.status}.` }).run(
        Router.patchSearch(AppRoute, $.props.route, { delivery: delivery.id }).pipe(Command.asNoop),
      ),
    FailedReplay: ($, { id, reason }) => $.evolve({ replayError: { delivery: id, reason } }),
  },
  head: () => [Head.title("Deliveries")],
  view: (h, model) =>
    DeliveriesView(h, model, {
      route: h.props.route,
      automations: h.queries.automations,
      deliveries: h.queries.deliveries,
      delivery: h.queries.delivery,
    }),
});

/** The page with its Commands and queries provided; they need `AutoClient`. */
export const DeliveriesPage = DeliveriesPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ListAutomations.layer,
      ListDeliveries.layer,
      GetDelivery.layer,
      RefreshDeliveries.layer,
      ReplayDelivery.layer,
    ),
  ),
);
