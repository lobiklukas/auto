/**
 * What came in to the hooks: the deliveries (of one automation, or all) with
 * their status and reason, a delivery's detail (headers, body, the event it
 * handed to its run, the run), and replay. The filter and the selected
 * delivery are the route's search, so a link or a reload shows the same.
 */
import { Layer, Schema } from "effect";
import { Command, Component, Head, Router } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { BackToList, ListItem, REFRESH_BUDGET } from "@/components/ListDetailSection";
import { toast, ToastProvider } from "@/components/ui/sonner";
import type { Delivery } from "../../../domain/Delivery.ts";
import { ListAutomations } from "../../automations/ListAutomations.ts";
import { GetDelivery } from "../../deliveries/GetDelivery.ts";
import { ListDeliveries, RefreshDeliveries } from "../../deliveries/ListDeliveries.ts";
import { AppRoute } from "../../routes.ts";
import { ReplayDelivery } from "./commands.ts";
import { DeliveriesMessage, DeliveriesModel, DeliveriesRoute } from "./DeliveriesModel.ts";
import { DeliveriesView } from "./deliveryViews.ts";

/** The toast a successful replay posts: the new delivery and its verdict. */
export const replayedToast = (delivery: Delivery) =>
  toast.success({
    id: `replayed-${delivery.id}`,
    title: `Replayed as ${delivery.id}: ${delivery.status}`,
  });

const silent = () => Component.noop;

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
  init: () => ({ replayError: null }),
  onPropsChange: ({ route: { search } }, { route: { search: before } }) =>
    // Another filter is a new list: focus stays on the filter.
    search.delivery === before.delivery || search.automation !== before.automation
      ? undefined
      : DeliveriesMessage.ChangedSelection({
          delivery: search.delivery ?? null,
          previous: before.delivery ?? null,
        }),
  update: {
    ChangedFilter: ($, { automationId }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          automation: automationId ?? undefined,
          delivery: undefined,
        }).pipe(Command.asNoop),
      ),
    PickedDelivery: ($, { id }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { delivery: id ?? undefined },
          // Each selection is its own entry, so Back goes through them.
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    ClickedRefresh: ($) =>
      $.run(RefreshDeliveries.make().pipe(Command.afterRefetch(REFRESH_BUDGET))),
    ClickedReplay: ($, { id }) => $.evolve({ replayError: null }).run(ReplayDelivery.make({ id })),
    SucceededReplay: ($, { delivery }) =>
      $.send(ToastProvider, replayedToast(delivery)).run(
        Router.patchSearch(AppRoute, $.props.route, { delivery: delivery.id }).pipe(Command.asNoop),
      ),
    FailedReplay: ($, { id, reason }) => $.evolve({ replayError: { delivery: id, reason } }),
    // Where the detail replaces the list, focus and scroll follow: to the detail's
    // top, then back to the row it came from. Side by side the back link is not
    // displayed, so it takes no focus and the page stays where it is.
    ChangedSelection: ($, { delivery, previous }) =>
      delivery !== null
        ? $.run(HtmlCommand.focus(BackToList, silent))
        : previous !== null
          ? $.run(HtmlCommand.focus(ListItem.at(previous), silent))
          : $.model,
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
