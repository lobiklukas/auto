/**
 * The overview page: automations (list, run now, delete, links to edit them
 * and to their deliveries) and runs (list, detail with live logs, cancel,
 * retry). The selected run is polled until it is finished and its last log
 * chunk is read.
 */
import { Layer, Option, Schema, Stream } from "effect";
import { Component, Head, Subscription } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, buttonClass } from "@/components/ui/button";
import { AutomationId, RunId } from "../../../domain/Ids.ts";
import { isFinished, type Run } from "../../../domain/Run.ts";
import { AppRoute } from "../../routes.ts";
import { AutomationList } from "./automationList.ts";
import {
  CancelRun,
  DeleteAutomation,
  LoadAutomations,
  LoadRunDetail,
  LoadRuns,
  RetryRun,
  TriggerRun,
} from "./commands.ts";
import { initModel, logCursor, OverviewMessage, OverviewModel } from "./OverviewModel.ts";
import { RunsSection } from "./runsSection.ts";

const RUN_POLL_INTERVAL = "1 second";

/** Whether the selected run still needs polling: it is not finished, or its logs are not all read. */
const isPolling = (model: OverviewModel): boolean =>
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

const overviewView = (h: Html.H<OverviewMessage>, model: OverviewModel) =>
  h.div.class("flex flex-col gap-8").children(
    model.notice !== null &&
      h.p
        .attr("role", "status")
        .class("rounded-lg border border-border bg-card px-3 py-2 text-sm")
        .children(model.notice),
    h.section
      .attr("aria-label", "Automations")
      .class("flex flex-col gap-4")
      .children(
        h.div.class("flex items-center justify-between gap-3").children(
          h.h2.class("text-lg font-medium").children("Automations"),
          h.div.class("flex items-center gap-2").children(
            Button(h, {
              variant: "outline",
              size: "sm",
              props: { disabled: h.isRunning(LoadAutomations) },
              onPress: OverviewMessage.ClickedRefreshAutomations(),
            }).children(h.isRunning(LoadAutomations) ? "Refreshing…" : "Refresh"),
            h.a
              .class(buttonClass({ size: "sm" }))
              .attr("href", AppRoute.NewAutomation.href())
              .children("New automation"),
          ),
        ),
        model.automationsError !== null &&
          h.p
            .attr("role", "alert")
            .class("text-sm text-destructive")
            .children(model.automationsError),
        AutomationList(h, model),
      ),
    RunsSection(h, model),
  );

const OverviewDef = Html.component({
  name: "OverviewPage",
  /** The run to select first (the `run` search param). */
  props: Schema.Struct({ initialRunId: Schema.NullOr(RunId) }),
  model: OverviewModel,
  message: OverviewMessage,
});

/** The page as defined, requiring its Commands. Tests resolve them by hand. */
export const OverviewPageNoDeps = OverviewDef.make({
  init: ($) => {
    const runId = $.props.initialRunId;
    const loads = $.set(initModel(runId)).run(
      LoadAutomations.make(),
      LoadRuns.make({ automationId: null }),
    );
    return runId === null ? loads : loads.run(LoadRunDetail.make({ id: runId, after: 0 }));
  },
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
      const nextFilter = Option.getOrNull(decoded);
      if (nextFilter === $.model.runFilter) return $.model;
      return $.evolve({
        runFilter: nextFilter,
        selectedRunId: null,
        runDetail: null,
        runsError: null,
      }).run(LoadRuns.make({ automationId: nextFilter }));
    },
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
          Stream.map(() => OverviewMessage.TickedRunPoll()),
        ),
      ),
  ],
  head: () => [Head.title("Automations")],
  view: overviewView,
});

/** The page with its Commands provided; they need `AutoClient`. */
export const OverviewPage = OverviewPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      LoadAutomations.layer,
      LoadRuns.layer,
      DeleteAutomation.layer,
      TriggerRun.layer,
      LoadRunDetail.layer,
      CancelRun.layer,
      RetryRun.layer,
    ),
  ),
);
