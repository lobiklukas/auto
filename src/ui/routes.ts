/**
 * The UI's pages. Pages print links with these, and `App` picks the page; the
 * servers answer every non-API path with the UI, so any of them can be loaded.
 */
import { Schema } from "effect";
import { Route } from "effect/ui";
import { AutomationId, DeliveryId, RunId } from "../domain/Ids.ts";
import { RunStatus } from "../domain/Run.ts";

export const AppRoute = Route.union({
  /**
   * Health at a glance: what runs now, what failed, which automations need attention. A refused
   * sign-in comes back here with its `error` code, which the login page explains.
   */
  Overview: Route.make("/", { search: { error: Schema.optional(Schema.String) } }),
  /** Every automation as a table. */
  Automations: Route.make("/automations"),
  NewAutomation: Route.make("/automations/new"),
  /** One automation: its config, webhook and recent runs. */
  Automation: Route.make("/automations/:id", { params: { id: AutomationId } }),
  EditAutomation: Route.make("/automations/:id/edit", { params: { id: AutomationId } }),
  /** Every run, filtered by automation and status. */
  Runs: Route.make("/runs", {
    search: { automation: Schema.optional(AutomationId), status: Schema.optional(RunStatus) },
  }),
  /** One run with its logs and event. */
  Run: Route.make("/runs/:id", { params: { id: RunId } }),
  Secrets: Route.make("/secrets"),
  /** The members and invitations. */
  Team: Route.make("/team"),
  /** The hook requests, of one automation when `automation` is set; `delivery` selects one. */
  Deliveries: Route.make("/deliveries", {
    search: { automation: Schema.optional(AutomationId), delivery: Schema.optional(DeliveryId) },
  }),
  NotFound: Route.make("/*"),
});
export type AppRoute = typeof AppRoute.Type;
