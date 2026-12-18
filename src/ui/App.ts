/**
 * The root component: automations (list, create, run now, delete) and runs
 * (list, detail with live logs, cancel, retry). The selected run is polled
 * until it is finished and its last log chunk is read.
 */
import { Layer, Schema, Stream } from "effect";
import { Component, Head, Subscription } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import { AutomationId, type RunId } from "../domain/Ids.ts";
import { isFinished, type Run } from "../domain/Run.ts";
import {
  AppMessage,
  AppModel,
  AutomationValidation,
  automationInput,
  emptyForm,
  initModel,
  logCursor,
  validateEnvRows,
} from "./AppModel.ts";
import {
  CancelRun,
  CreateAutomation,
  DeleteAutomation,
  LoadAutomations,
  LoadRunDetail,
  LoadRuns,
  RetryRun,
  TriggerRun,
} from "./commands.ts";
import { AutomationForm, AutomationList } from "./views/automations.ts";
import { RunsSection } from "./views/runs.ts";

export const RUN_POLL_INTERVAL = "1 second";

/** Whether the selected run still needs polling: it is not finished, or its logs are not all read. */
const isPolling = (model: AppModel): boolean =>
  model.selectedRunId !== null &&
  !(
    model.runDetail !== null &&
    model.runDetail.id === model.selectedRunId &&
    isFinished(model.runDetail.status) &&
    model.logsDone
  );

const replaceRun = (runs: ReadonlyArray<Run>, run: Run): ReadonlyArray<Run> =>
  runs.map((existing) => (existing.id === run.id ? run : existing));

/** The fields that select a run and start reading its logs from the start. */
const selectRun = (id: RunId, run: Run | null) => ({
  selectedRunId: id,
  runDetail: run,
  logs: [],
  logsDone: false,
  runDetailError: null,
});

const appView = (h: Html.H<AppMessage>, model: AppModel) =>
  h.main.class("mx-auto flex min-h-screen max-w-6xl flex-col gap-8 px-6 py-10").children(
    h.header
      .class("flex flex-col gap-2")
      .children(
        h.p
          .class("font-mono text-xs uppercase tracking-[0.2em] text-muted-foreground")
          .children("automation orchestrator"),
        h.h1.class("text-3xl font-semibold tracking-tight").children("auto"),
        h.p
          .class("max-w-2xl text-sm text-muted-foreground")
          .children(
            "Trigger endpoint → workflow in ",
            h.code.class("font-mono text-foreground").children(".auto"),
            ". Create an automation, fire its webhook, and follow the run's logs.",
          ),
      ),
    model.notice !== null &&
      h.p
        .attr("role", "status")
        .class("rounded-lg border border-border bg-card px-3 py-2 text-sm")
        .children(model.notice),
    h.div.class("grid gap-8 lg:grid-cols-2").children(
      h.section
        .attr("aria-label", "Automations")
        .class("flex flex-col gap-4")
        .children(
          h.div.class("flex items-center justify-between gap-3").children(
            h.h2.class("text-lg font-medium").children("Automations"),
            Button(h, {
              variant: "outline",
              size: "sm",
              props: { disabled: h.isRunning(LoadAutomations) },
              onPress: AppMessage.ClickedRefreshAutomations(),
            }).children(h.isRunning(LoadAutomations) ? "Refreshing…" : "Refresh"),
          ),
          model.automationsError !== null &&
            h.p
              .attr("role", "alert")
              .class("text-sm text-destructive")
              .children(model.automationsError),
          AutomationList(h, model),
        ),
      AutomationForm(h, model),
    ),
    RunsSection(h, model),
  );

const AppDef = Html.component({ name: "App", model: AppModel, message: AppMessage });

/** The root as defined, requiring its Commands. Tests resolve them by hand. */
export const AppNoDeps = AppDef.make({
  init: ($) =>
    $.set(initModel()).run(LoadAutomations.make(), LoadRuns.make({ automationId: null })),
  update: {
    SucceededLoadAutomations: ($, { automations }) =>
      $.evolve({ automations, automationsError: null }),
    FailedLoadAutomations: ($, { reason }) => $.evolve({ automationsError: reason }),
    ClickedRefreshAutomations: ($) =>
      $.evolve({ automationsError: null, notice: null }).run(LoadAutomations.make()),
    SucceededLoadRuns: ($, { automationId, runs }) =>
      automationId === $.model.runFilter ? $.evolve({ runs, runsError: null }) : $.model,
    FailedLoadRuns: ($, { reason }) => $.evolve({ runsError: reason }),
    ClickedRefreshRuns: ($) =>
      $.evolve({ runsError: null }).run(LoadRuns.make({ automationId: $.model.runFilter })),
    ChangedRunFilter: ($, { value }) => {
      const decoded = Schema.decodeUnknownOption(AutomationId)(value);
      const nextFilter = decoded._tag === "Some" ? decoded.value : null;
      if (nextFilter === $.model.runFilter) return $.model;
      return $.evolve({
        runFilter: nextFilter,
        selectedRunId: null,
        runDetail: null,
        runsError: null,
      }).run(LoadRuns.make({ automationId: nextFilter }));
    },
    UpdatedField: ($, { field, value }) =>
      $.evolve({
        form: (form) => AutomationValidation.change(form, field, value),
        envError: null,
        submitError: null,
        notice: null,
      }),
    UpdatedEnvKey: ($, { id, value }) =>
      $.evolve({
        envRows: (rows) => rows.map((row) => (row.id === id ? { ...row, key: value } : row)),
        envError: null,
        submitError: null,
      }),
    UpdatedEnvValue: ($, { id, value }) =>
      $.evolve({
        envRows: (rows) => rows.map((row) => (row.id === id ? { ...row, value } : row)),
        envError: null,
        submitError: null,
      }),
    ClickedAddEnvRow: ($) =>
      $.evolve({
        envRows: [...$.model.envRows, { id: `env-${$.model.nextEnvRowId}`, key: "", value: "" }],
        nextEnvRowId: $.model.nextEnvRowId + 1,
        envError: null,
      }),
    ClickedRemoveEnvRow: ($, { id }) =>
      $.evolve({ envRows: $.model.envRows.filter((row) => row.id !== id), envError: null }),
    SubmittedAutomationForm: ($) => {
      const form = AutomationValidation.submit($.model.form);
      const values = AutomationValidation.validate(form).value;
      const envCheck = validateEnvRows($.model.envRows);
      if (values._tag === "None" || envCheck.error !== null) {
        return $.evolve({ form, envError: envCheck.error, submitError: null });
      }
      return $.evolve({ form, envError: null, submitError: null }).run(
        CreateAutomation.make({ input: automationInput(values.value, envCheck.rows) }),
      );
    },
    SucceededCreateAutomation: ($, { automation }) =>
      $.evolve({
        automations: $.model.automations.some((existing) => existing.id === automation.id)
          ? $.model.automations
          : [...$.model.automations, automation],
        form: emptyForm(),
        envRows: [],
        nextEnvRowId: 0,
        envError: null,
        submitError: null,
        automationsError: null,
        notice: `Created automation “${automation.name}”.`,
      }).run(LoadAutomations.make()),
    FailedCreateAutomation: ($, { reason }) => $.evolve({ submitError: reason }),
    ClickedDeleteAutomation: ($, { id }) =>
      $.evolve({ automationsError: null, notice: null }).run(DeleteAutomation.make({ id })),
    SucceededDeleteAutomation: ($, { id }) => {
      const nextFilter = $.model.runFilter === id ? null : $.model.runFilter;
      return $.evolve({
        automations: $.model.automations.filter((automation) => automation.id !== id),
        runFilter: nextFilter,
        selectedRunId: null,
        runDetail: null,
        automationsError: null,
        notice: "Automation deleted.",
      }).run(LoadAutomations.make(), LoadRuns.make({ automationId: nextFilter }));
    },
    FailedDeleteAutomation: ($, { reason }) => $.evolve({ automationsError: reason }),
    ClickedTriggerRun: ($, { automationId }) =>
      $.evolve({ automationsError: null, notice: null }).run(TriggerRun.make({ automationId })),
    SucceededTriggerRun: ($, { response: { delivery, run } }) => {
      if (run === null) {
        const reason = delivery.reason === null ? "" : `: ${delivery.reason}`;
        return $.evolve({ notice: `Delivery ${delivery.status}${reason}.` });
      }
      return $.evolve({
        ...selectRun(run.id, run),
        runsError: null,
        notice: delivery.reason === null ? "Run queued." : `Run ${delivery.reason}.`,
      }).run(LoadRuns.make({ automationId: $.model.runFilter }));
    },
    FailedTriggerRun: ($, { reason }) => $.evolve({ automationsError: reason }),
    ClickedRun: ($, { id }) =>
      $.evolve(selectRun(id, null)).run(LoadRunDetail.make({ id, after: 0 })),
    SucceededLoadRunDetail: ($, { run, logs }) => {
      if (run.id !== $.model.selectedRunId) return $.model;
      // Polls can overlap, so only chunks past the cursor are new.
      const cursor = logCursor($.model);
      const fresh = logs.chunks.filter((chunk) => chunk.seq > cursor);
      return $.evolve({
        runDetail: run,
        runs: replaceRun($.model.runs, run),
        logs: [...$.model.logs, ...fresh],
        logsDone: logs.done,
        runDetailError: null,
      });
    },
    FailedLoadRunDetail: ($, { reason }) => $.evolve({ runDetailError: reason }),
    TickedRunPoll: ($) =>
      $.model.selectedRunId === null
        ? $.model
        : $.run(LoadRunDetail.make({ id: $.model.selectedRunId, after: logCursor($.model) })),
    ClickedCancelRun: ($, { id }) =>
      $.evolve({ runDetailError: null, notice: null }).run(CancelRun.make({ id })),
    SucceededCancelRun: ($, { run }) =>
      $.evolve({
        runDetail: $.model.selectedRunId === run.id ? run : $.model.runDetail,
        runs: replaceRun($.model.runs, run),
        notice: run.status === "cancelled" ? "Run cancelled." : "Cancel requested.",
      }),
    FailedCancelRun: ($, { reason }) => $.evolve({ runDetailError: reason }),
    ClickedRetryRun: ($, { id }) =>
      $.evolve({ runDetailError: null, notice: null }).run(RetryRun.make({ id })),
    SucceededRetryRun: ($, { run }) =>
      $.evolve({ ...selectRun(run.id, run), notice: "Retry queued." }).run(
        LoadRuns.make({ automationId: $.model.runFilter }),
      ),
    FailedRetryRun: ($, { reason }) => $.evolve({ runDetailError: reason }),
  },
  subscriptions: ({ model }) => [
    isPolling(model) &&
      Subscription.make("poll-run", model.selectedRunId, () =>
        Stream.tick(RUN_POLL_INTERVAL).pipe(
          Stream.drop(1),
          Stream.map(() => AppMessage.TickedRunPoll()),
        ),
      ),
  ],
  head: () => [Head.title("auto")],
  view: appView,
});

/** The root with its Commands provided. The entry provides `ApiClient`. */
export const App = AppNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      LoadAutomations.layer,
      LoadRuns.layer,
      CreateAutomation.layer,
      DeleteAutomation.layer,
      TriggerRun.layer,
      LoadRunDetail.layer,
      CancelRun.layer,
      RetryRun.layer,
    ),
  ),
);
