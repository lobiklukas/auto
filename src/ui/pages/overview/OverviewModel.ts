/**
 * The overview page's messages and Model. The automations, the runs and the
 * followed run are its query results; the run filter and the selected run
 * are its route's search.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { HookResponse } from "../../../domain/Delivery.ts";
import { AutomationId, RunId } from "../../../domain/Ids.ts";
import { Run } from "../../../domain/Run.ts";
import { AppRoute } from "../../routes.ts";

/** The page's props: its route, whose search holds the run filter and the selected run. */
export const OverviewRoute = AppRoute.subset(["Overview"]);
export type OverviewRoute = typeof OverviewRoute.Type;

export const OverviewMessage = UiSchema.TaggedEnum({
  ClickedRefreshAutomations: {},
  ClickedRefreshRuns: {},
  ChangedRunFilter: { automationId: Schema.NullOr(AutomationId) },
  ClickedRunNow: { automationId: AutomationId },
  QueuedRunNowForm: { response: HookResponse },
  RequestedCloseRunNowForm: {},
  ClickedCopyHookUrl: { automationId: AutomationId },
  CopiedHookUrl: { url: Schema.String, copied: Schema.Boolean },
  ClickedDeleteAutomation: { id: AutomationId },
  ClickedKeepAutomation: {},
  ConfirmedDeleteAutomation: { id: AutomationId, name: Schema.String },
  SucceededDeleteAutomation: { id: AutomationId, name: Schema.String },
  FailedDeleteAutomation: { reason: Schema.String },
  ClickedCancelRun: { id: RunId },
  SucceededCancelRun: { run: Run },
  FailedCancelRun: { id: RunId, reason: Schema.String },
  ClickedRetryRun: { id: RunId },
  SucceededRetryRun: { run: Run },
  FailedRetryRun: { id: RunId, reason: Schema.String },
});
export type OverviewMessage = typeof OverviewMessage.Type;

export const OverviewModel = Schema.Struct({
  /** The automation whose "Run now" form is open. */
  runNowFor: Schema.NullOr(AutomationId),
  /** The automation whose Delete waits for a confirmation. */
  confirmingDelete: Schema.NullOr(AutomationId),
  automationError: Schema.NullOr(Schema.String),
  /** Why the run could not be cancelled or retried; shown while it is the selection. */
  runError: Schema.NullOr(Schema.Struct({ run: RunId, reason: Schema.String })),
  notice: Schema.NullOr(Schema.String),
});
export type OverviewModel = typeof OverviewModel.Type;

export const initModel = (): OverviewModel => ({
  runNowFor: null,
  confirmingDelete: null,
  automationError: null,
  runError: null,
  notice: null,
});
