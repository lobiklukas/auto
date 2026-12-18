/**
 * The UI's pages. Pages print links with these, and `App` picks the page; the
 * servers answer every non-API path with the UI, so any of them can be loaded.
 */
import { Schema } from "effect";
import { Route } from "effect/ui";
import { AutomationId, DeliveryId, RunId } from "../domain/Ids.ts";

export const AppRoute = Route.union({
  /** The automations and the runs, of one automation when `automation` is set; `run` selects one. */
  Overview: Route.make("/", {
    search: { automation: Schema.optional(AutomationId), run: Schema.optional(RunId) },
  }),
  NewAutomation: Route.make("/automations/new"),
  EditAutomation: Route.make("/automations/:id/edit", { params: { id: AutomationId } }),
  Secrets: Route.make("/secrets"),
  /** The hook requests, of one automation when `automation` is set; `delivery` selects one. */
  Deliveries: Route.make("/deliveries", {
    search: { automation: Schema.optional(AutomationId), delivery: Schema.optional(DeliveryId) },
  }),
  NotFound: Route.make("/*"),
});
export type AppRoute = typeof AppRoute.Type;
