/**
 * Every run, newest first, filtered by automation and status. The filters
 * are the route's search, so a link or a reload shows the same; the list
 * polls while one of its runs is unfinished.
 */
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { Loading, PageHeader, panelClass } from "@/components/layout";
import { automationNamer, panelTableClass, RunsTable } from "@/components/runs";
import { runStatusLook } from "@/components/status";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem, ToggleGroupRoot } from "@/components/ui/toggle-group";
import { Icon } from "@/lib/icon";
import { ActivityIcon, RefreshCwIcon } from "@/lib/icons";
import { failureMessage } from "@/lib/results";
import type { Automation } from "../../../domain/Automation.ts";
import { AutomationId } from "../../../domain/Ids.ts";
import { RunStatus } from "../../../domain/Run.ts";
import { ListAutomations } from "../../automations/ListAutomations.ts";
import { AppRoute } from "../../routes.ts";
import {
  ListRecentRuns,
  RECENT_RUNS_LIMIT,
  RefreshRuns,
  REFRESH_RUNS_BUDGET,
} from "../../runs/ListRuns.ts";

/** The page's props: its route, whose search holds the filters. */
export const RunsRoute = AppRoute.subset(["Runs"]);
export type RunsRoute = typeof RunsRoute.Type;

export const RunsMessage = UiSchema.TaggedEnum({
  ChangedAutomationFilter: { automationId: Schema.NullOr(AutomationId) },
  /** The status group's value: `["all"]`, one status, or `[]` when the pressed one is pressed again. */
  ChangedStatusFilter: { value: Schema.Array(Schema.String) },
  ClickedRefresh: {},
});
export type RunsMessage = typeof RunsMessage.Type;

type H = Html.H<RunsMessage>;

/** The status filter's "every status" item. */
const ALL = "all";

const STATUS_FILTERS: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
  { value: ALL, label: "All" },
  ...RunStatus.literals.map((status) => ({ value: status, label: runStatusLook[status].label })),
];

const decodeStatus = Schema.decodeUnknownOption(RunStatus);
const decodeAutomationId = Schema.decodeUnknownOption(AutomationId);

const FilterBar = (h: H, route: RunsRoute, automations: ReadonlyArray<Automation>) => {
  const { automation, status } = route.search;
  return h.div.class("flex flex-wrap items-center gap-2").children(
    NativeSelect(h, {
      value: automation ?? "",
      class: "w-56 max-w-full max-sm:min-w-0 max-sm:flex-1",
      onChange: ({ value }) =>
        RunsMessage.ChangedAutomationFilter({
          automationId: Option.getOrNull(decodeAutomationId(value)),
        }),
    })
      .attr("aria-label", "Filter by automation")
      .children(
        NativeSelectOption(h).attr("value", "").children("All automations"),
        automations.map((item) =>
          NativeSelectOption(h).key(item.id).attr("value", item.id).children(item.name),
        ),
      ),
    // On a phone the statuses take their own line, under the automation and Refresh.
    h.div.class("max-w-full overflow-x-auto max-sm:order-last").children(
      ToggleGroup(h, {
        props: {
          value: [status ?? ALL],
          items: STATUS_FILTERS.map(({ value }) => ({ value })),
        },
        onEmit: { Toggled: ({ value }) => RunsMessage.ChangedStatusFilter({ value }) },
        view: (group) =>
          ToggleGroupRoot(h, group, { variant: "outline", size: "sm" })
            .attr("aria-label", "Filter by status")
            .children(
              STATUS_FILTERS.map((item) =>
                ToggleGroupItem(h, group, {
                  value: item.value,
                  variant: "outline",
                  size: "sm",
                  class: "text-muted-foreground aria-pressed:text-foreground",
                })
                  .key(item.value)
                  .children(item.label),
              ),
            ),
      }),
    ),
    Button(h, {
      variant: "outline",
      size: "sm",
      class: "ml-auto",
      props: { type: "button", disabled: h.isRunning(RefreshRuns) },
      onPress: RunsMessage.ClickedRefresh(),
    }).children(
      Icon(h, RefreshCwIcon, { class: "size-3.5" }),
      h.isRunning(RefreshRuns) ? "Refreshing…" : "Refresh",
    ),
  );
};

const NoRuns = (h: H, filtered: boolean) =>
  Empty(h, { class: "rounded-lg border border-dashed border-border py-12" }).children(
    EmptyHeader(h).children(
      EmptyMedia(h, { variant: "icon" }).children(Icon(h, ActivityIcon)),
      EmptyTitle(h).children(filtered ? "No runs match these filters" : "No runs yet"),
      EmptyDescription(h).children(
        filtered
          ? "Try another automation or status, or clear the filters."
          : "Fire an automation's webhook, or use its Run now, to see a run here.",
      ),
    ),
    EmptyContent(h).children(
      filtered
        ? h.a
            .attr("href", AppRoute.Runs.href({ search: {} }))
            .class("text-sm text-foreground underline underline-offset-4")
            .children("Clear filters")
        : h.a
            .attr("href", AppRoute.Automations.href())
            .class("text-sm text-foreground underline underline-offset-4")
            .children("Go to automations"),
    ),
  );

const description = (count: number | undefined): string => {
  if (count === undefined) return "Every run, newest first.";
  if (count >= RECENT_RUNS_LIMIT) return `The newest ${count} runs.`;
  return `${count} ${count === 1 ? "run" : "runs"}, newest first.`;
};

/** The page as defined, requiring its Commands and queries. Tests resolve them by hand. */
export const RunsPageNoDeps = Html.component({
  name: "RunsPage",
  props: Schema.Struct({ route: RunsRoute }),
  model: Schema.Null,
  message: RunsMessage,
  queries: {
    /** For the filter, and to name each run's automation. */
    automations: { query: ListAutomations, args: () => ({}) },
    runs: {
      query: ListRecentRuns,
      args: ({ props }) => ({
        automationId: props.route.search.automation ?? null,
        status: props.route.search.status ?? null,
        limit: RECENT_RUNS_LIMIT,
      }),
    },
  },
}).make({
  init: () => null,
  update: {
    ChangedAutomationFilter: ($, { automationId }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          automation: automationId ?? undefined,
        }).pipe(Command.asNoop),
      ),
    ChangedStatusFilter: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          // Pressing the pressed status again goes back to every status.
          status: Option.getOrUndefined(decodeStatus(value[0])),
        }).pipe(Command.asNoop),
      ),
    ClickedRefresh: ($) =>
      $.run(RefreshRuns.make().pipe(Command.afterRefetch(REFRESH_RUNS_BUDGET))),
  },
  head: () => [Head.title("Runs")],
  view: (h) => {
    const { route } = h.props;
    const automations = AsyncResult.getOrElse(h.queries.automations, () => []);
    const result = h.queries.runs;
    const runs = AsyncResult.getOrElse(result, () => []);
    const error = failureMessage(result);
    const filtered = route.search.automation !== undefined || route.search.status !== undefined;
    return h.div.class("flex flex-col gap-4").children(
      PageHeader(h, {
        title: "Runs",
        description: description(AsyncResult.isSuccess(result) ? runs.length : undefined),
      }),
      FilterBar(h, route, automations),
      error !== null && ErrorAlert(h).children(`Couldn't read the runs: ${error}`),
      AsyncResult.isInitial(result)
        ? Loading(h, "Loading runs…")
        : runs.length === 0
          ? error === null && NoRuns(h, filtered)
          : h.div
              .class(panelClass, panelTableClass, "overflow-hidden")
              .children(
                RunsTable(h, runs, { automationName: automationNamer(automations), label: "Runs" }),
              ),
    );
  },
});

/** The page with its Commands and queries provided; they need `AutoClient`. */
export const RunsPage = RunsPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(ListAutomations.layer, ListRecentRuns.layer, RefreshRuns.layer)),
);
