/**
 * Every automation as a table: its last run's status, its name and
 * workflow, its trigger, the strip of its recent runs and when it last ran,
 * with Run now and a menu (copy the webhook URL, edit, deliveries, delete).
 * The search filters by name or repository on the client.
 */
import { DateTime, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { PageHeader } from "@/components/layout";
import { RunStrip, runsOf } from "@/components/runs";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { ToastProvider } from "@/components/ui/sonner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatShortMinute, formatShortTime, formatTimestamp } from "@/lib/format";
import { Icon } from "@/lib/icon";
import { PlayIcon, PlusIcon, SearchIcon, WorkflowIcon } from "@/lib/icons";
import { failureMessage } from "@/lib/results";
import { cn } from "@/lib/utils";
import type { AutoClientError } from "../../../client/AutoClient.ts";
import type { Automation } from "../../../domain/Automation.ts";
import { HookResponse } from "../../../domain/Delivery.ts";
import { AutomationId } from "../../../domain/Ids.ts";
import type { Run } from "../../../domain/Run.ts";
import { ListAutomations } from "../../automations/ListAutomations.ts";
import { AppRoute } from "../../routes.ts";
import { ListRuns } from "../../runs/ListRuns.ts";
import {
  automationActionResultCases,
  CopyHookUrl,
  copiedHookUrlToast,
  DeleteAutomation,
  deletedToast,
  queuedRunToast,
} from "./automationsCommands.ts";
import {
  AutomationActionsMenu,
  DeleteAutomationDialog,
  DisabledBadge,
  LastRunStatus,
  nextRunOf,
  RunNowSheet,
  TriggerBadge,
} from "./automationViews.ts";

const AppNavigation = Router.navigable(AppRoute);

export const AutomationsMessage = UiSchema.TaggedEnum({
  ...automationActionResultCases,
  UpdatedSearch: { value: Schema.String },
  ClickedRunNow: { id: AutomationId },
  RequestedCloseRunNow: {},
  QueuedRunNow: { response: HookResponse },
  RequestedOpenMenu: { id: AutomationId },
  RequestedCloseMenu: {},
  PickedCopyHookUrl: { id: AutomationId },
  PickedDelete: { id: AutomationId, name: Schema.String },
  ClickedKeepAutomation: {},
  ConfirmedDeleteAutomation: { id: AutomationId, name: Schema.String },
});
export type AutomationsMessage = typeof AutomationsMessage.Type;

const DeleteTarget = Schema.Struct({ id: AutomationId, name: Schema.String });

export const AutomationsModel = Schema.Struct({
  /** What the search box holds; matched against names and repositories. */
  search: Schema.String,
  /** The automation whose actions menu is open. */
  menuFor: Schema.NullOr(AutomationId),
  /** The automation whose "Run now" sheet is open. */
  runNowFor: Schema.NullOr(AutomationId),
  /** The automation whose Delete waits for a confirmation. */
  confirmingDelete: Schema.NullOr(DeleteTarget),
  deleteError: Schema.NullOr(Schema.String),
});
export type AutomationsModel = typeof AutomationsModel.Type;

type H = Html.H<AutomationsMessage>;

/** The automations whose name or repository holds the search, ignoring case. */
export const matchingAutomations = (
  automations: ReadonlyArray<Automation>,
  search: string,
): ReadonlyArray<Automation> => {
  const query = search.trim().toLowerCase();
  if (query === "") return automations;
  return automations.filter(
    (automation) =>
      automation.name.toLowerCase().includes(query) ||
      automation.repo.toLowerCase().includes(query),
  );
};

const SearchBox = (h: H, model: AutomationsModel) =>
  InputGroup(h, { class: "h-8 w-full sm:max-w-xs" }).children(
    InputGroupInput(h, {
      props: { value: model.search },
      onUpdate: ({ value }) => AutomationsMessage.UpdatedSearch({ value }),
    }).attrs({
      type: "search",
      "aria-label": "Search automations",
      placeholder: "Search by name or repository…",
      autocomplete: "off",
      spellcheck: "false",
    }),
    InputGroupAddon(h).children(Icon(h, SearchIcon, { class: "size-3.5" })),
  );

const headClass = "h-9 text-xs font-medium text-muted-foreground";

const AutomationsHeader = (h: H) =>
  TableHeader(h).children(
    TableRow(h, { class: "hover:bg-transparent" }).children(
      TableHead(h, { class: cn(headClass, "w-10 pl-4 sm:w-32") }).children(
        h.span.class("max-sm:sr-only").children("Status"),
      ),
      TableHead(h, { class: headClass }).children("Name"),
      TableHead(h, { class: cn(headClass, "hidden md:table-cell") }).children("Trigger"),
      TableHead(h, { class: cn(headClass, "hidden lg:table-cell") }).children("Recent"),
      TableHead(h, { class: cn(headClass, "hidden sm:table-cell") }).children("Last run"),
      TableHead(h, { class: cn(headClass, "pr-4 text-right") }).children(
        h.span.class("sr-only").children("Actions"),
      ),
    ),
  );

const AutomationRow = (
  h: H,
  model: AutomationsModel,
  automation: Automation,
  runs: ReadonlyArray<Run>,
) => {
  const last = runs[0];
  const { id, name } = automation;
  const nextRun = nextRunOf(automation, DateTime.nowUnsafe());
  return TableRow(h, { class: "group/row" })
    .key(id)
    .attrs({
      "data-automation-id": id,
      "data-enabled": automation.enabled ? "true" : "false",
    })
    .children(
      TableCell(h, { class: "w-10 py-3 pl-4" }).children(LastRunStatus(h, last)),
      TableCell(h, { class: "w-full max-w-0 min-w-36 py-3 sm:w-[36%]" }).children(
        h.div.class("flex min-w-0 flex-col gap-0.5").children(
          h.div.class("flex min-w-0 items-center gap-2").children(
            h.a
              .attr("href", AppRoute.Automation.href({ params: { id } }))
              .class(
                cn(
                  "min-w-0 truncate rounded-sm text-sm font-medium outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring",
                  automation.enabled ? "text-foreground" : "text-muted-foreground",
                ),
              )
              .children(name),
            !automation.enabled && DisabledBadge(h),
          ),
          h.span
            .class("min-w-0 truncate font-mono text-xs text-faint")
            .attr("title", `${automation.repo} · ${automation.autoDir}`)
            .children(`${automation.repo} · ${automation.autoDir}`),
        ),
      ),
      TableCell(h, { class: "hidden py-3 md:table-cell" }).children(
        h.div.class("flex flex-col items-start gap-1").children(
          TriggerBadge(h, automation),
          nextRun !== null &&
            h.span
              .class("text-xs text-muted-foreground tabular-nums")
              .attrs({ title: formatTimestamp(nextRun), "data-slot": "next-run" })
              .children(`Next ${formatShortMinute(nextRun)}`),
        ),
      ),
      TableCell(h, { class: "hidden py-3 lg:table-cell" }).children(RunStrip(h, runs)),
      TableCell(h, {
        class: "hidden py-3 text-sm text-muted-foreground tabular-nums sm:table-cell",
      })
        .attr("title", last === undefined ? "No runs yet" : formatTimestamp(last.queuedAt))
        .children(last === undefined ? "—" : formatShortTime(last.queuedAt)),
      TableCell(h, { class: "py-3 pr-4" }).children(
        h.div.class("flex items-center justify-end gap-1").children(
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { type: "button" },
            onPress: AutomationsMessage.ClickedRunNow({ id }),
          })
            .attrs({
              "aria-label": `Run now: ${name}`,
              title: "Run now",
              "aria-haspopup": "dialog",
              "aria-expanded": model.runNowFor === id ? "true" : "false",
            })
            .children(
              Icon(h, PlayIcon, { class: "size-3" }),
              h.span.class("max-sm:sr-only").children("Run now"),
            ),
          AutomationActionsMenu(h, {
            automation,
            open: model.menuFor === id,
            messages: {
              open: AutomationsMessage.RequestedOpenMenu({ id }),
              close: AutomationsMessage.RequestedCloseMenu(),
              copyHookUrl: AutomationsMessage.PickedCopyHookUrl({ id }),
              delete: AutomationsMessage.PickedDelete({ id, name }),
            },
          }),
        ),
      ),
    );
};

const SKELETON_ROWS = 5;

const LoadingRows = (h: H) =>
  TableBody(h).children(
    Array.from({ length: SKELETON_ROWS }, (_, index) =>
      TableRow(h, { class: "hover:bg-transparent" })
        .key(`skeleton-${index}`)
        .attr("aria-hidden", "true")
        .children(
          TableCell(h, { class: "w-10 py-3.5 pl-4" }).children(
            Skeleton(h, { class: "size-3.5 rounded-full" }),
          ),
          TableCell(h, { class: "py-3.5" }).children(
            h.div
              .class("flex flex-col gap-1.5")
              .children(Skeleton(h, { class: "h-3.5 w-36" }), Skeleton(h, { class: "h-3 w-56" })),
          ),
          TableCell(h, { class: "hidden py-3.5 md:table-cell" }).children(
            Skeleton(h, { class: "h-5 w-16" }),
          ),
          TableCell(h, { class: "hidden py-3.5 lg:table-cell" }).children(
            Skeleton(h, { class: "h-5 w-36" }),
          ),
          TableCell(h, { class: "hidden py-3.5 sm:table-cell" }).children(
            Skeleton(h, { class: "h-3 w-24" }),
          ),
          TableCell(h, { class: "py-3.5 pr-4" }).children(
            h.div
              .class("flex justify-end gap-1")
              .children(Skeleton(h, { class: "h-7 w-20" }), Skeleton(h, { class: "size-7" })),
          ),
        ),
    ),
  );

const tableFrameClass = "overflow-hidden rounded-lg border border-border bg-card";

const NoAutomations = (h: H) =>
  Empty(h, { class: "rounded-lg border border-dashed border-border py-14" }).children(
    EmptyHeader(h).children(
      EmptyMedia(h, { variant: "icon" }).children(Icon(h, WorkflowIcon)),
      EmptyTitle(h).children("No automations yet"),
      EmptyDescription(h).children(
        "An automation runs the workflow in a repository's ",
        h.code.class("font-mono text-xs text-foreground").children(".auto"),
        " folder when its trigger fires.",
      ),
    ),
    EmptyContent(h).children(
      h.a
        .class(buttonVariants())
        .attr("href", AppRoute.NewAutomation.href())
        .children(Icon(h, PlusIcon), "Create automation"),
    ),
  );

const NoMatches = (h: H, search: string) =>
  Empty(h, { class: "rounded-lg border border-dashed border-border py-12" }).children(
    EmptyHeader(h).children(
      EmptyMedia(h, { variant: "icon" }).children(Icon(h, SearchIcon)),
      EmptyTitle(h).children(`No automations match “${search.trim()}”`),
      EmptyDescription(h).children("The search reads names and repositories."),
    ),
    EmptyContent(h).children(
      Button(h, {
        variant: "outline",
        props: { type: "button" },
        onPress: AutomationsMessage.UpdatedSearch({ value: "" }),
      }).children("Clear search"),
    ),
  );

type AutomationsData = {
  readonly automations: AsyncResult.AsyncResult<ReadonlyArray<Automation>, AutoClientError>;
  readonly runs: ReadonlyArray<Run>;
  readonly deleting: boolean;
};

const automationsView = (h: H, model: AutomationsModel, data: AutomationsData) => {
  const loaded = AsyncResult.value(data.automations);
  const error = failureMessage(data.automations);
  const all = Option.getOrElse(loaded, () => []);
  const shown = matchingAutomations(all, model.search);
  const runNowAutomation = all.find((automation) => automation.id === model.runNowFor) ?? null;
  const filtering = model.search.trim() !== "";
  const content = Option.isNone(loaded)
    ? error === null
      ? h.div
          .class(tableFrameClass)
          .attr("aria-busy", "true")
          .children(
            h.p.class("sr-only").children("Loading automations…"),
            Table(h)
              .attr("aria-label", "Automations")
              .children(AutomationsHeader(h), LoadingRows(h)),
          )
      : null
    : all.length === 0
      ? NoAutomations(h)
      : shown.length === 0
        ? NoMatches(h, model.search)
        : h.div.class(tableFrameClass).children(
            Table(h)
              .attr("aria-label", "Automations")
              .children(
                AutomationsHeader(h),
                TableBody(h).children(
                  shown.map((automation) =>
                    AutomationRow(h, model, automation, runsOf(data.runs, automation.id)),
                  ),
                ),
              ),
          );
  return h.div.class("flex flex-col").children(
    PageHeader(h, {
      title: "Automations",
      description:
        "Each one runs the workflow in its repository's .auto folder when its trigger fires.",
      actions: [
        h.a
          .class(buttonVariants())
          .attr("href", AppRoute.NewAutomation.href())
          .children(Icon(h, PlusIcon), "New automation"),
      ],
    }),
    h.div.class("flex flex-col gap-4").children(
      h.div.class("flex flex-wrap items-center justify-between gap-3").children(
        SearchBox(h, model),
        Option.isSome(loaded) &&
          h.p
            .class("text-xs text-faint tabular-nums")
            .attr("aria-live", "polite")
            .children(
              filtering
                ? `${shown.length} of ${all.length} automations`
                : `${all.length} ${all.length === 1 ? "automation" : "automations"}`,
            ),
      ),
      model.deleteError !== null && ErrorAlert(h).children(model.deleteError),
      error !== null && ErrorAlert(h).children(error),
      content,
    ),
    DeleteAutomationDialog(h, {
      target: model.confirmingDelete,
      deleting: data.deleting,
      keep: AutomationsMessage.ClickedKeepAutomation(),
      confirm: ({ id, name }) => AutomationsMessage.ConfirmedDeleteAutomation({ id, name }),
    }),
    RunNowSheet(h, {
      automation: runNowAutomation,
      close: AutomationsMessage.RequestedCloseRunNow(),
      queued: (response) => AutomationsMessage.QueuedRunNow({ response }),
    }),
  );
};

/** The page as defined, requiring its Commands and queries. Tests resolve them by hand. */
export const AutomationsPageNoDeps = Html.component({
  name: "AutomationsPage",
  model: AutomationsModel,
  message: AutomationsMessage,
  queries: {
    automations: { query: ListAutomations, args: () => ({}) },
    /** Every automation's newest runs, for the status glyphs and the run strips. */
    runs: { query: ListRuns, args: () => ({ automationId: null }) },
  },
}).make({
  init: (): AutomationsModel => ({
    search: "",
    menuFor: null,
    runNowFor: null,
    confirmingDelete: null,
    deleteError: null,
  }),
  update: {
    UpdatedSearch: ($, { value }) => $.evolve({ search: value }),
    ClickedRunNow: ($, { id }) => $.evolve({ runNowFor: id, menuFor: null }),
    RequestedCloseRunNow: ($) => $.evolve({ runNowFor: null }),
    QueuedRunNow: ($, { response }) => {
      const queued = $.send(ToastProvider, queuedRunToast(response)).evolve({ runNowFor: null });
      return response.run === null
        ? queued
        : queued.run(
            AppNavigation.Run.push({ params: { id: response.run.id } }).pipe(Command.asNoop),
          );
    },
    RequestedOpenMenu: ($, { id }) => $.evolve({ menuFor: id }),
    RequestedCloseMenu: ($) => $.evolve({ menuFor: null }),
    PickedCopyHookUrl: ($, { id }) => $.run(CopyHookUrl.make({ automationId: id })),
    CopiedHookUrl: ($, { url, copied }) => $.send(ToastProvider, copiedHookUrlToast(url, copied)),
    PickedDelete: ($, { id, name }) =>
      $.evolve({ confirmingDelete: { id, name }, deleteError: null }),
    ClickedKeepAutomation: ($) => $.evolve({ confirmingDelete: null }),
    ConfirmedDeleteAutomation: ($, { id, name }) =>
      $.evolve({ confirmingDelete: null }).run(DeleteAutomation.make({ id, name })),
    SucceededDeleteAutomation: ($, { id, name }) =>
      $.send(ToastProvider, deletedToast(id, name)).evolve({
        runNowFor: $.model.runNowFor === id ? null : $.model.runNowFor,
      }),
    FailedDeleteAutomation: ($, { reason }) => $.evolve({ deleteError: reason }),
  },
  head: () => [Head.title("Automations")],
  view: (h, model) =>
    automationsView(h, model, {
      automations: h.queries.automations,
      runs: AsyncResult.getOrElse(h.queries.runs, () => []),
      deleting: h.isRunning(DeleteAutomation),
    }),
});

/** The page with its Commands and queries provided; they need `AutoClient`. */
export const AutomationsPage = AutomationsPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(ListAutomations.layer, ListRuns.layer, DeleteAutomation.layer)),
);
