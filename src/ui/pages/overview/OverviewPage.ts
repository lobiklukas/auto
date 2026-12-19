/**
 * Health at a glance: what runs now, what is queued, what failed and the
 * success rate over the newest runs; the automations that need attention;
 * the newest runs; and every automation's recent runs as a strip.
 */
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { Loading, PageHeader, panelClass } from "@/components/layout";
import {
  automationNamer,
  panelTableClass,
  RunsTable,
  RunStrip,
  runsOf,
  successRate,
} from "@/components/runs";
import {
  runStatusLook,
  RunStatusLabel,
  StatusDot,
  StatusGlyph,
  type StatusLook,
} from "@/components/status";
import { buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatShortTime, formatTimestamp } from "@/lib/format";
import { Icon } from "@/lib/icon";
import {
  ArrowRightIcon,
  CircleCheckIcon,
  CirclePauseIcon,
  CircleDashedIcon,
  PlusIcon,
  WorkflowIcon,
} from "@/lib/icons";
import { failureMessage } from "@/lib/results";
import { cn } from "@/lib/utils";
import type { Automation } from "../../../domain/Automation.ts";
import type { Run } from "../../../domain/Run.ts";
import { ListAutomations } from "../../automations/ListAutomations.ts";
import { AppRoute } from "../../routes.ts";
import { ListRecentRuns, RECENT_RUNS_LIMIT } from "../../runs/ListRuns.ts";
import {
  type Attention,
  attentionReason,
  needingAttention,
  type RunStats,
  type RunWindow,
  statsOf,
  windowCaption,
  windowOf,
} from "./health.ts";

type H = Html.H<never>;

/** How many runs "Recent runs" shows. */
const RECENT_LENGTH = 10;

const sectionTitleClass = "text-sm font-semibold";
const sectionHeaderClass =
  "flex min-h-12 items-center justify-between gap-3 border-b border-border px-4 py-2.5";
const textLinkClass =
  "inline-flex items-center gap-1 rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

// ── Stat strip ────────────────────────────────────────────────────────────

type StatCell = {
  readonly label: string;
  readonly value: string | null;
  readonly caption: string;
  readonly href?: string;
  /** The dot by the label: the status the number counts, while it is above 0. */
  readonly dot?: StatusLook | null;
  /** Succeeded over finished, 0–100, drawn as a thin bar. */
  readonly rate?: number | null;
};

const StatCellView = (h: H, cell: StatCell) => {
  const body = [
    h.span
      .key("label")
      .class("flex items-center gap-2 text-[13px] text-muted-foreground")
      .children(cell.dot !== undefined && cell.dot !== null && StatusDot(h, cell.dot), cell.label),
    cell.value === null
      ? Skeleton(h, { class: "h-8 w-14" }).key("value")
      : h.span
          .key("value")
          .class("font-mono text-2xl font-semibold tracking-[-0.02em] text-foreground tabular-nums")
          .children(cell.value),
    cell.rate !== undefined &&
      h.span
        .key("bar")
        .attr("aria-hidden", "true")
        .class("block h-1 w-full overflow-hidden rounded-full bg-white/[0.08]")
        .children(
          cell.rate !== null &&
            h.span
              .class("block h-full rounded-full bg-success")
              .attr("style", `width:${cell.rate}%`),
        ),
    h.span.key("caption").class("text-xs text-faint").children(cell.caption),
  ];
  const cellClass = "flex min-w-0 flex-col gap-1.5 bg-card px-4 py-3.5";
  return cell.href === undefined
    ? h.div.class(cellClass).attr("data-stat", cell.label).children(body)
    : h.a
        .attrs({ href: cell.href, "data-stat": cell.label })
        .class(
          cellClass,
          "outline-none transition-colors duration-150 hover:bg-hover focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        )
        .children(body);
};

const StatStrip = (h: H, stats: RunStats | null, window: RunWindow | null) => {
  const caption = window === null ? "Reading runs…" : windowCaption(window);
  const value = (count: (stats: RunStats) => number) =>
    stats === null ? null : String(count(stats));
  const cells: ReadonlyArray<StatCell> = [
    {
      label: "Running now",
      value: value((s) => s.running),
      caption,
      href: AppRoute.Runs.href({ search: { status: "running" } }),
      dot: stats !== null && stats.running > 0 ? runStatusLook.running : null,
    },
    {
      label: "Queued",
      value: value((s) => s.queued),
      caption,
      dot: stats !== null && stats.queued > 0 ? runStatusLook.queued : null,
    },
    {
      label: "Failed",
      value: value((s) => s.failed),
      caption: window === null ? caption : `Failed or interrupted · ${caption}`,
      href: AppRoute.Runs.href({ search: { status: "failed" } }),
      dot: stats !== null && stats.failed > 0 ? runStatusLook.failed : null,
    },
    {
      label: "Success rate",
      value: stats === null ? null : stats.rate === null ? "—" : `${stats.rate}%`,
      caption:
        stats === null ? caption : `${stats.succeeded} of ${stats.finished} finished · ${caption}`,
      rate: stats?.rate ?? null,
    },
  ];
  return h.div
    .attr("aria-label", "Run stats")
    .attr("role", "group")
    .class(
      "grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border lg:grid-cols-4",
    )
    .children(cells.map((cell) => StatCellView(h, cell).key(cell.label)));
};

// ── Needs attention ───────────────────────────────────────────────────────

const attentionLook = (item: Attention): StatusLook => {
  switch (item._tag) {
    case "LastRunFailed":
      return runStatusLook[item.run.status];
    case "Disabled":
      return { label: "Disabled", tone: "neutral", icon: CirclePauseIcon };
    case "NoRuns":
      return { label: "No runs", tone: "neutral", icon: CircleDashedIcon };
  }
};

const AttentionRow = (h: H, item: Attention, window: RunWindow) => {
  const { automation } = item;
  return h.li
    .key(automation.id)
    .attr("data-attention", item._tag)
    .class("flex items-center gap-3 px-4 py-3")
    .children(
      StatusGlyph(h, attentionLook(item)),
      h.div.class("flex min-w-0 flex-1 flex-col gap-0.5").children(
        h.a
          .attr("href", AppRoute.Automation.href({ params: { id: automation.id } }))
          .class(
            "truncate rounded-sm text-sm font-medium text-foreground outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring",
          )
          .children(automation.name),
        h.span
          .class("font-mono text-xs text-muted-foreground tabular-nums")
          .children(attentionReason(item, window)),
      ),
      item._tag === "LastRunFailed" &&
        h.a
          .attrs({
            href: AppRoute.Run.href({ params: { id: item.run.id } }),
            "aria-label": `View run of ${automation.name}`,
          })
          .class(buttonVariants({ variant: "outline", size: "sm" }))
          .children("View run", Icon(h, ArrowRightIcon, { class: "size-3.5" })),
    );
};

const NeedsAttention = (
  h: H,
  automations: AsyncResult.AsyncResult<ReadonlyArray<Automation>, { readonly message: string }>,
  runs: ReadonlyArray<Run> | null,
  window: RunWindow | null,
) => {
  const items =
    runs !== null && window !== null && AsyncResult.isSuccess(automations)
      ? { list: needingAttention(automations.value, runs), window }
      : null;
  return h.section
    .attr("aria-labelledby", "needs-attention")
    .class(panelClass, "flex flex-col overflow-hidden")
    .children(
      h.div
        .class(sectionHeaderClass)
        .children(
          h.div
            .class("flex items-baseline gap-2")
            .children(
              h.h2.id("needs-attention").class(sectionTitleClass).children("Needs attention"),
              items !== null &&
                items.list.length > 0 &&
                h.span
                  .class("font-mono text-xs text-faint tabular-nums")
                  .children(String(items.list.length)),
            ),
        ),
      items === null
        ? h.div.class("px-4").children(Loading(h, "Checking automations…"))
        : items.list.length === 0
          ? Empty(h, { class: "py-10" }).children(
              EmptyHeader(h).children(
                EmptyMedia(h, { variant: "icon" }).children(
                  Icon(h, CircleCheckIcon, { class: "text-success" }),
                ),
                EmptyTitle(h).children("All clear"),
                EmptyDescription(h).children(
                  "Every automation is enabled and its last run did not fail.",
                ),
              ),
              EmptyContent(h).children(
                h.a
                  .attr("href", AppRoute.Automations.href())
                  .class(textLinkClass)
                  .children("View automations"),
              ),
            )
          : h.ul
              .attr("aria-label", "Automations needing attention")
              .class("divide-y divide-border")
              .children(items.list.map((item) => AttentionRow(h, item, items.window))),
    );
};

// ── Recent runs ───────────────────────────────────────────────────────────

const RecentRuns = (
  h: H,
  runs: ReadonlyArray<Run> | null,
  automationName: (id: Run["automationId"]) => string,
) =>
  h.section
    .attr("aria-labelledby", "recent-runs")
    .class(panelClass, panelTableClass, "flex min-w-0 flex-col overflow-hidden")
    .children(
      h.div.class(sectionHeaderClass).children(
        h.h2.id("recent-runs").class(sectionTitleClass).children("Recent runs"),
        h.a
          .attr("href", AppRoute.Runs.href({ search: {} }))
          .class(textLinkClass)
          .children("View all runs", Icon(h, ArrowRightIcon, { class: "size-3.5" })),
      ),
      runs === null
        ? h.div.class("px-4").children(Loading(h, "Loading runs…"))
        : runs.length === 0
          ? Empty(h, { class: "py-10" }).children(
              EmptyHeader(h).children(
                EmptyTitle(h).children("No runs yet"),
                EmptyDescription(h).children(
                  "Fire an automation's webhook, or use its Run now, to see a run here.",
                ),
              ),
            )
          : RunsTable(h, runs.slice(0, RECENT_LENGTH), {
              automationName,
              label: "Recent runs",
              compact: true,
            }),
    );

// ── Automations health ────────────────────────────────────────────────────

const HealthRow = (h: H, automation: Automation, runs: ReadonlyArray<Run>) => {
  const own = runsOf(runs, automation.id);
  const last = own[0];
  const rate = successRate(own);
  return TableRow(h)
    .key(automation.id)
    .children(
      TableCell(h, { class: "w-32" }).children(
        last === undefined
          ? h.span
              .attr("data-status", "none")
              .class("inline-flex h-6 items-center gap-1.5 text-[13px] text-faint")
              .children(Icon(h, CircleDashedIcon, { class: "size-3.5" }), "No runs")
          : RunStatusLabel(h, last.status),
      ),
      TableCell(h).children(
        h.div.class("flex max-w-44 min-w-0 flex-col gap-0.5 sm:max-w-72").children(
          h.a
            .attr("href", AppRoute.Automation.href({ params: { id: automation.id } }))
            .class(
              cn(
                "truncate rounded-sm text-sm font-medium outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring",
                automation.enabled ? "text-foreground" : "text-faint",
              ),
            )
            .children(automation.name),
          h.span
            .class("truncate font-mono text-xs text-muted-foreground")
            .attr("title", automation.repo)
            .children(automation.repo),
        ),
      ),
      TableCell(h, { class: "hidden md:table-cell" }).children(RunStrip(h, own)),
      TableCell(h, {
        class:
          "hidden text-right font-mono text-xs text-muted-foreground tabular-nums sm:table-cell",
      }).children(rate === null ? "—" : `${rate}%`),
      TableCell(h, { class: "text-right font-mono text-xs text-faint tabular-nums" })
        .attr("title", last === undefined ? undefined : formatTimestamp(last.queuedAt))
        .children(last === undefined ? "—" : formatShortTime(last.queuedAt)),
    );
};

const AutomationsHealth = (
  h: H,
  automations: AsyncResult.AsyncResult<ReadonlyArray<Automation>, { readonly message: string }>,
  runs: ReadonlyArray<Run>,
) => {
  const error = failureMessage(automations);
  const list = AsyncResult.getOrElse(automations, () => []);
  return h.section
    .attr("aria-labelledby", "automations-health")
    .class(panelClass, panelTableClass, "flex min-w-0 flex-col overflow-hidden")
    .children(
      h.div.class(sectionHeaderClass).children(
        h.div
          .class("flex items-baseline gap-2")
          .children(
            h.h2.id("automations-health").class(sectionTitleClass).children("Automations health"),
            AsyncResult.isSuccess(automations) &&
              h.span
                .class("font-mono text-xs text-faint tabular-nums")
                .children(String(list.length)),
          ),
        h.a
          .attr("href", AppRoute.Automations.href())
          .class(textLinkClass)
          .children("All automations", Icon(h, ArrowRightIcon, { class: "size-3.5" })),
      ),
      error !== null &&
        h.div
          .class("p-4")
          .children(ErrorAlert(h).children(`Couldn't read the automations: ${error}`)),
      AsyncResult.isInitial(automations)
        ? h.div.class("px-4").children(Loading(h, "Loading automations…"))
        : list.length === 0
          ? error === null &&
            Empty(h, { class: "py-10" }).children(
              EmptyHeader(h).children(
                EmptyMedia(h, { variant: "icon" }).children(Icon(h, WorkflowIcon)),
                EmptyTitle(h).children("No automations yet"),
                EmptyDescription(h).children(
                  "An automation turns a webhook into a run of the workflow in your repository's .auto folder.",
                ),
              ),
              EmptyContent(h).children(
                h.a
                  .attr("href", AppRoute.NewAutomation.href())
                  .class(buttonVariants({ size: "sm" }))
                  .children(Icon(h, PlusIcon), "New automation"),
              ),
            )
          : Table(h, { class: "text-[13px]" })
              .attr("aria-label", "Automations health")
              .children(
                TableHeader(h).children(
                  TableRow(h, { class: "hover:bg-transparent" }).children(
                    TableHead(h, { class: "w-32" }).children("Status"),
                    TableHead(h).children("Automation"),
                    TableHead(h, { class: "hidden md:table-cell" }).children("Recent runs"),
                    TableHead(h, { class: "hidden text-right sm:table-cell" }).children("Success"),
                    TableHead(h, { class: "text-right" }).children("Last run"),
                  ),
                ),
                TableBody(h).children(list.map((automation) => HealthRow(h, automation, runs))),
              ),
    );
};

// ── Page ──────────────────────────────────────────────────────────────────

/** The page as defined, requiring its queries. Tests resolve them by hand. */
export const OverviewPageNoDeps = Html.component({
  name: "OverviewPage",
  props: Schema.Struct({}),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    automations: { query: ListAutomations, args: () => ({}) },
    runs: {
      query: ListRecentRuns,
      args: () => ({ automationId: null, status: null, limit: RECENT_RUNS_LIMIT }),
    },
  },
}).make({
  init: () => null,
  update: ($) => $.model,
  head: () => [Head.title("Overview")],
  view: (h) => {
    const { automations } = h.queries;
    const runsResult = h.queries.runs;
    const runs = AsyncResult.isSuccess(runsResult) ? runsResult.value : null;
    const window = runs === null ? null : windowOf(runs, RECENT_RUNS_LIMIT);
    const runsError = failureMessage(runsResult);
    const automationName = automationNamer(AsyncResult.getOrElse(automations, () => []));
    return h.div.class("flex flex-col gap-6").children(
      PageHeader(h, {
        title: "Overview",
        description: "What runs now, what failed, and which automations need you.",
        actions: [
          h.a
            .attr("href", AppRoute.NewAutomation.href())
            .class(buttonVariants())
            .children(Icon(h, PlusIcon), "New automation"),
        ],
      }),
      runsError !== null && ErrorAlert(h).children(`Couldn't read the runs: ${runsError}`),
      StatStrip(h, runs === null ? null : statsOf(runs), window),
      h.div
        .class("grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]")
        .children(
          NeedsAttention(h, automations, runs, window),
          RecentRuns(h, runs, automationName),
        ),
      AutomationsHealth(h, automations, runs ?? []),
    );
  },
});

/** The page with its queries provided; they need `AutoClient`. */
export const OverviewPage = OverviewPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(ListAutomations.layer, ListRecentRuns.layer)),
);
