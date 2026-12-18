/** The overview page's messages and Model: the automations, and the runs with the selected run's logs. */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Automation } from "../../../domain/Automation.ts";
import { HookResponse } from "../../../domain/Delivery.ts";
import { AutomationId, RunId } from "../../../domain/Ids.ts";
import { Run, RunLogChunk, RunLogPage } from "../../../domain/Run.ts";

export const OverviewMessage = UiSchema.TaggedEnum({
  SucceededLoadAutomations: { automations: Schema.Array(Automation) },
  FailedLoadAutomations: { reason: Schema.String },
  ClickedRefreshAutomations: {},
  SucceededLoadRuns: { automationId: Schema.NullOr(AutomationId), runs: Schema.Array(Run) },
  FailedLoadRuns: { reason: Schema.String },
  ClickedRefreshRuns: {},
  ChangedRunFilter: { value: Schema.String },
  ClickedDeleteAutomation: { id: AutomationId },
  SucceededDeleteAutomation: { id: AutomationId },
  FailedDeleteAutomation: { reason: Schema.String },
  ClickedTriggerRun: { automationId: AutomationId },
  SucceededTriggerRun: { response: HookResponse },
  FailedTriggerRun: { reason: Schema.String },
  ClickedRun: { id: RunId },
  SucceededLoadRunDetail: { run: Run, logs: RunLogPage },
  FailedLoadRunDetail: { reason: Schema.String },
  TickedRunPoll: {},
  ClickedCancelRun: { id: RunId },
  SucceededCancelRun: { run: Run },
  FailedCancelRun: { reason: Schema.String },
  ClickedRetryRun: { id: RunId },
  SucceededRetryRun: { run: Run },
  FailedRetryRun: { reason: Schema.String },
});
export type OverviewMessage = typeof OverviewMessage.Type;

export const OverviewModel = Schema.Struct({
  automations: Schema.Array(Automation),
  automationsError: Schema.NullOr(Schema.String),
  runs: Schema.Array(Run),
  runsError: Schema.NullOr(Schema.String),
  runFilter: Schema.NullOr(AutomationId),
  selectedRunId: Schema.NullOr(RunId),
  /** The selected run as last fetched, and the log chunks read so far. */
  runDetail: Schema.NullOr(Run),
  logs: Schema.Array(RunLogChunk),
  /** The selected run is finished and every chunk is read: polling stops. */
  logsDone: Schema.Boolean,
  runDetailError: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
});
export type OverviewModel = typeof OverviewModel.Type;

export const initModel = (selectedRunId: RunId | null): OverviewModel => ({
  automations: [],
  automationsError: null,
  runs: [],
  runsError: null,
  runFilter: null,
  selectedRunId,
  runDetail: null,
  logs: [],
  logsDone: false,
  runDetailError: null,
  notice: null,
});

/** The last log `seq` the Model holds; the next poll asks for chunks after it. */
export const logCursor = (model: OverviewModel): number => model.logs.at(-1)?.seq ?? 0;
