/**
 * The overview page: automations (list, run now, copy the webhook URL,
 * delete, links to edit them and to their deliveries) and runs (list, detail
 * with live logs, cancel, retry). The run filter and the selected run are
 * the route's search, so a link or a reload shows the same.
 */
import { Layer, Schema } from "effect";
import { Command, Component, Head, Router } from "effect/ui";
import { AsyncResult } from "effect/reactivity";
import { Html } from "effect/ui/html";
import { REFRESH_BUDGET } from "@/components/ListDetailSection";
import { Alert, Notice } from "@/components/ui/alert";
import { Button, buttonClass } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { failureMessage } from "@/lib/results";
import type { HookResponse } from "../../../domain/Delivery.ts";
import { ListAutomations, RefreshAutomations } from "../../automations/ListAutomations.ts";
import { AppRoute } from "../../routes.ts";
import { FollowRun } from "../../runs/FollowRun.ts";
import { ListRuns, RefreshRuns } from "../../runs/ListRuns.ts";
import { AutomationList, type OverviewData } from "./automationList.ts";
import { CancelRun, CopyHookUrl, DeleteAutomation, RetryRun } from "./commands.ts";
import { initModel, OverviewMessage, OverviewModel, OverviewRoute } from "./OverviewModel.ts";
import { RunsSection } from "./runsSection.ts";

const queuedNotice = ({ delivery, run }: HookResponse): string => {
  if (run === null) {
    return `Delivery ${delivery.status}${delivery.reason === null ? "" : `: ${delivery.reason}`}.`;
  }
  return delivery.reason === null ? "Run queued." : `Run ${delivery.reason}.`;
};

const overviewView = (h: Html.H<OverviewMessage>, model: OverviewModel, data: OverviewData) => {
  const automationError = model.automationError ?? failureMessage(data.automations);
  const count = AsyncResult.isSuccess(data.automations) ? data.automations.value.length : undefined;
  return h.div.class("flex flex-col gap-10").children(
    h.section
      .attr("aria-label", "Automations")
      .class("flex flex-col gap-4")
      .children(
        h.div.class("flex flex-wrap items-end justify-between gap-x-6 gap-y-4").children(
          h.div
            .class("flex min-w-0 flex-col gap-1.5")
            .children(
              h.div
                .class("flex items-baseline gap-2.5")
                .children(
                  h.h2.class("text-2xl font-semibold tracking-[-0.02em]").children("Automations"),
                  count !== undefined &&
                    h.span
                      .class("font-mono text-sm text-faint tabular-nums")
                      .children(String(count)),
                ),
              h.p
                .class("text-sm text-muted-foreground text-pretty")
                .children(
                  "Each one turns a webhook into a run of the workflow in its repository's ",
                  h.code.class("font-mono text-[13px] text-foreground").children(".auto"),
                  " folder.",
                ),
            ),
          h.div.class("flex items-center gap-2").children(
            Button(h, {
              variant: "outline",
              size: "default",
              props: { type: "button" },
              onPress: OverviewMessage.ClickedRefreshAutomations(),
            }).children(Icon(h, "refresh").class("size-3.5"), "Refresh"),
            h.a
              .class(buttonClass())
              .attr("href", AppRoute.NewAutomation.href())
              .children(Icon(h, "plus"), "New automation"),
          ),
        ),
        model.notice !== null &&
          Notice(h).children(
            Icon(h, "check").class("mt-0.5 size-3.5 shrink-0 text-success"),
            model.notice,
          ),
        automationError !== null && Alert(h).children(automationError),
        AutomationList(h, model, data),
      ),
    RunsSection(h, model, data),
  );
};

const OverviewDef = Html.component({
  name: "OverviewPage",
  props: Schema.Struct({ route: OverviewRoute }),
  model: OverviewModel,
  message: OverviewMessage,
  queries: {
    automations: { query: ListAutomations, args: () => ({}) },
    runs: {
      query: ListRuns,
      args: ({ props }) => ({ automationId: props.route.search.automation ?? null }),
    },
    // Every automation's recent runs for the run strips; unfiltered, `runs` already holds them.
    recentRuns: {
      query: ListRuns,
      args: ({ props }) =>
        props.route.search.automation === undefined ? undefined : { automationId: null },
    },
    run: {
      query: FollowRun,
      // Another run's detail would offer its Cancel or Retry under this selection.
      dropPrevious: true,
      args: ({ props }) => {
        const id = props.route.search.run;
        return id === undefined ? undefined : { id };
      },
    },
  },
});

/** The page as defined, requiring its Commands and queries. Tests resolve them by hand. */
export const OverviewPageNoDeps = OverviewDef.make({
  init: () => initModel(),
  update: {
    ClickedRefreshAutomations: ($) =>
      $.evolve({ automationError: null, notice: null }).run(RefreshAutomations.make()),
    ClickedRefreshRuns: ($) =>
      $.evolve({ runError: null }).run(
        RefreshRuns.make().pipe(Command.afterRefetch(REFRESH_BUDGET)),
      ),
    ChangedRunFilter: ($, { automationId }) =>
      $.evolve({ runError: null }).run(
        Router.patchSearch(AppRoute, $.props.route, {
          automation: automationId ?? undefined,
          run: undefined,
        }).pipe(Command.asNoop),
      ),
    ClickedRunNow: ($, { automationId }) =>
      $.evolve({
        runNowFor: $.model.runNowFor === automationId ? null : automationId,
        notice: null,
      }),
    QueuedRunNowForm: ($, { response }) => {
      const queued = $.evolve({ runNowFor: null, notice: queuedNotice(response) });
      return response.run === null
        ? queued
        : queued.run(
            Router.patchSearch(AppRoute, $.props.route, { run: response.run.id }).pipe(
              Command.asNoop,
            ),
          );
    },
    RequestedCloseRunNowForm: ($) => $.evolve({ runNowFor: null }),
    ClickedCopyHookUrl: ($, { automationId }) =>
      $.evolve({ notice: null }).run(CopyHookUrl.make({ automationId })),
    CopiedHookUrl: ($, { url, copied }) =>
      $.evolve({ notice: copied ? `Copied the webhook URL ${url}.` : `Webhook URL: ${url}` }),
    ClickedDeleteAutomation: ($, { id }) =>
      $.evolve({ confirmingDelete: id, automationError: null, notice: null }),
    ClickedKeepAutomation: ($) => $.evolve({ confirmingDelete: null }),
    ConfirmedDeleteAutomation: ($, { id, name }) =>
      $.evolve({ confirmingDelete: null }).run(DeleteAutomation.make({ id, name })),
    SucceededDeleteAutomation: ($, { id, name }) => {
      const deleted = $.evolve({ notice: `Deleted ${name}.` });
      const { automation } = $.props.route.search;
      return automation === id
        ? deleted.run(
            Router.patchSearch(AppRoute, $.props.route, {
              automation: undefined,
              run: undefined,
            }).pipe(Command.asNoop),
          )
        : deleted;
    },
    FailedDeleteAutomation: ($, { reason }) => $.evolve({ automationError: reason }),
    ClickedCancelRun: ($, { id }) =>
      $.evolve({ runError: null, notice: null }).run(CancelRun.make({ id })),
    SucceededCancelRun: ($, { run }) =>
      $.evolve({ notice: run.status === "cancelled" ? "Run cancelled." : "Cancel requested." }),
    FailedCancelRun: ($, { id, reason }) => $.evolve({ runError: { run: id, reason } }),
    ClickedRetryRun: ($, { id }) =>
      $.evolve({ runError: null, notice: null }).run(RetryRun.make({ id })),
    SucceededRetryRun: ($, { run }) =>
      $.evolve({ notice: "Retry queued." }).run(
        Router.patchSearch(AppRoute, $.props.route, { run: run.id }).pipe(Command.asNoop),
      ),
    FailedRetryRun: ($, { id, reason }) => $.evolve({ runError: { run: id, reason } }),
  },
  head: () => [Head.title("Automations")],
  view: (h, model) =>
    overviewView(h, model, {
      route: h.props.route,
      automations: h.queries.automations,
      runs: h.queries.runs,
      recentRuns: AsyncResult.getOrElse(
        h.props.route.search.automation === undefined ? h.queries.runs : h.queries.recentRuns,
        () => [],
      ),
      run: h.queries.run,
    }),
});

/** The page with its Commands and queries provided; they need `AutoClient`. */
export const OverviewPage = OverviewPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ListAutomations.layer,
      ListRuns.layer,
      FollowRun.layer,
      RefreshAutomations.layer,
      RefreshRuns.layer,
      DeleteAutomation.layer,
      CancelRun.layer,
      RetryRun.layer,
    ),
  ),
);
