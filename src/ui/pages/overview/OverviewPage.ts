/**
 * The overview page: automations (list, run now, copy the webhook URL,
 * delete, links to edit them and to their deliveries) and runs (list, detail
 * with live logs, cancel, retry). The run filter and the selected run are
 * the route's search, so a link or a reload shows the same.
 */
import { Layer, Schema } from "effect";
import { Command, Component, Head, Router } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, buttonClass } from "@/components/ui/button";
import { failureMessage } from "@/lib/results";
import type { HookResponse } from "../../../domain/Delivery.ts";
import { ListAutomations, RefreshAutomations } from "../../automations/ListAutomations.ts";
import { AppRoute } from "../../routes.ts";
import { FollowRun } from "../../runs/FollowRun.ts";
import { ListRuns, RefreshRuns } from "../../runs/ListRuns.ts";
import { AutomationList, type OverviewData } from "./automationList.ts";
import { CancelRun, CopyHookUrl, DeleteAutomation, RetryRun } from "./commands.ts";
import { initModel, OverviewMessage, OverviewModel, OverviewRoute } from "./OverviewModel.ts";
import { RunNowForm } from "./RunNowForm.ts";
import { RunsSection } from "./runsSection.ts";

const queuedNotice = ({ delivery, run }: HookResponse): string => {
  if (run === null) {
    return `Delivery ${delivery.status}${delivery.reason === null ? "" : `: ${delivery.reason}`}.`;
  }
  return delivery.reason === null ? "Run queued." : `Run ${delivery.reason}.`;
};

const overviewView = (h: Html.H<OverviewMessage>, model: OverviewModel, data: OverviewData) => {
  const automationError = model.automationError ?? failureMessage(data.automations);
  return h.div.class("flex flex-col gap-8").children(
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
              props: { type: "button" },
              onPress: OverviewMessage.ClickedRefreshAutomations(),
            }).children("Refresh"),
            h.a
              .class(buttonClass({ size: "sm" }))
              .attr("href", AppRoute.NewAutomation.href())
              .children("New automation"),
          ),
        ),
        automationError !== null &&
          h.p.attr("role", "alert").class("text-sm text-destructive").children(automationError),
        AutomationList(h, model, data, (automation) =>
          RunNowForm(h, {
            key: automation.id,
            props: { automation },
            onEmit: {
              Queued: ({ response }) => OverviewMessage.QueuedRunNowForm({ response }),
              Closed: () => OverviewMessage.ClosedRunNowForm(),
            },
          }),
        ),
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
    run: {
      query: FollowRun,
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
    ClickedRefreshRuns: ($) => $.evolve({ runError: null }).run(RefreshRuns.make()),
    ChangedRunFilter: ($, { automationId }) =>
      $.evolve({ runError: null }).run(
        Router.patchSearch(AppRoute, $.props.route, {
          automation: automationId ?? undefined,
          run: undefined,
        }).pipe(Command.asNoop),
      ),
    ClickedRun: ($, { id }) =>
      $.evolve({ runError: null }).run(
        Router.patchSearch(AppRoute, $.props.route, { run: id }).pipe(Command.asNoop),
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
    ClosedRunNowForm: ($) => $.evolve({ runNowFor: null }),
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
    FailedCancelRun: ($, { reason }) => $.evolve({ runError: reason }),
    ClickedRetryRun: ($, { id }) =>
      $.evolve({ runError: null, notice: null }).run(RetryRun.make({ id })),
    SucceededRetryRun: ($, { run }) =>
      $.evolve({ notice: "Retry queued." }).run(
        Router.patchSearch(AppRoute, $.props.route, { run: run.id }).pipe(Command.asNoop),
      ),
    FailedRetryRun: ($, { reason }) => $.evolve({ runError: reason }),
  },
  head: () => [Head.title("Automations")],
  view: (h, model) =>
    overviewView(h, model, {
      route: h.props.route,
      automations: h.queries.automations,
      runs: h.queries.runs,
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
