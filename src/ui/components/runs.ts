/**
 * Run views shared by the overview, the runs page and an automation's page:
 * the run strip (an automation's recent runs as status bars) and the runs
 * table (status, automation, run id, attempt, duration, queued).
 */
import type { Html } from "effect/ui/html";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDuration, formatShortTime, formatTimestamp, shortId } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Automation } from "../../domain/Automation.ts";
import type { AutomationId } from "../../domain/Ids.ts";
import { isFinished, type Run } from "../../domain/Run.ts";
import { AppRoute } from "../routes.ts";
import { runStatusLook, RunStatusLabel, toneFill } from "./status.ts";

/** How many runs a strip shows, oldest on the left. */
export const STRIP_LENGTH = 20;

/** The runs of one automation, newest first. */
export const runsOf = (runs: ReadonlyArray<Run>, id: AutomationId): ReadonlyArray<Run> =>
  runs.filter((run) => run.automationId === id);

/** An automation's name, or its id when it is not in the list (deleted, or not read yet). */
export const automationNamer =
  (automations: ReadonlyArray<Automation>) =>
  (id: AutomationId): string =>
    automations.find((automation) => automation.id === id)?.name ?? id;

/** The share of finished runs that succeeded, as a whole percent; null while none finished. */
export const successRate = (runs: ReadonlyArray<Run>): number | null => {
  const finished = runs.filter((run) => isFinished(run.status));
  if (finished.length === 0) return null;
  const succeeded = finished.filter((run) => run.status === "succeeded").length;
  return Math.round((succeeded / finished.length) * 100);
};

/**
 * An automation's recent runs, oldest → newest; each bar links to its run.
 * Empty slots keep every strip the same width so strips line up in a column.
 */
export const RunStrip = <M>(
  h: Html.H<M>,
  runs: ReadonlyArray<Run>,
  options: { readonly length?: number; readonly selected?: string | undefined } = {},
) => {
  const length = options.length ?? STRIP_LENGTH;
  const shown = runs.slice(0, length).toReversed();
  return h.div
    .attrs({
      role: "group",
      "aria-label": runs.length === 0 ? "No runs yet" : `Last ${shown.length} runs`,
      "data-slot": "run-strip",
    })
    .class("flex h-5 items-end gap-[2px]")
    .children(
      Array.from({ length: length - shown.length }, (_, index) =>
        h.span
          .key(`empty-${index}`)
          .attr("aria-hidden", "true")
          .class("h-full w-[5px] rounded-[1px] bg-white/[0.06]"),
      ),
      shown.map((run) => {
        const look = runStatusLook[run.status];
        return h.a
          .key(run.id)
          .attrs({
            href: AppRoute.Run.href({ params: { id: run.id } }),
            "aria-label": `${look.label} run ${run.id}`,
            title: `${look.label} · ${formatTimestamp(run.queuedAt)}`,
            "data-strip-status": run.status,
          })
          .class(
            "h-full w-[5px] rounded-[1px] outline-none transition-opacity duration-150 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring",
            toneFill[look.tone],
            run.status === "running" && "animate-pulse",
            options.selected === run.id
              ? "ring-1 ring-foreground ring-offset-1 ring-offset-background"
              : "opacity-85",
          );
      }),
    );
};

/** On a panel around a table: the first and last columns line up with the panel's 16px inset. */
export const panelTableClass =
  "[&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4";

/** Which columns a runs table shows; the automation column is dropped on an automation's page. */
export type RunsTableOptions = {
  readonly automationName?: ((id: AutomationId) => string) | undefined;
  readonly label?: string;
  /** For a narrow card: drops the attempt column and keeps the run id from 2xl up. */
  readonly compact?: boolean;
};

/**
 * Runs as a table. Each row's run id is the link to the run (`data-run-id`),
 * and the whole row is clickable through it. On a phone the id is only for
 * screen readers and the time sits under the automation's name.
 */
export const RunsTable = <M>(
  h: Html.H<M>,
  runs: ReadonlyArray<Run>,
  options: RunsTableOptions = {},
) => {
  const named = options.automationName !== undefined;
  const compact = options.compact === true;
  // Where the id is hidden its cell takes no room; the link still covers the row.
  const idCell = compact ? "w-0 p-0 2xl:w-auto 2xl:px-3 2xl:py-2.5" : "max-md:w-0 max-md:p-0";
  const idText = compact ? "max-2xl:sr-only" : "max-md:sr-only";
  const queuedCell = named ? "hidden text-right sm:table-cell" : "text-right";
  return Table(h, { class: "text-sm" })
    .attr("aria-label", options.label ?? "Run history")
    .children(
      TableHeader(h).children(
        TableRow(h, { class: "hover:bg-transparent" }).children(
          TableHead(h, { class: "sm:w-32" }).children("Status"),
          named && TableHead(h).children("Automation"),
          TableHead(h, { class: idCell }).children(h.span.class(idText).children("Run")),
          !compact && TableHead(h, { class: "hidden md:table-cell" }).children("Attempt"),
          TableHead(h, { class: "text-right" }).children("Duration"),
          TableHead(h, { class: queuedCell }).children("Queued"),
        ),
      ),
      TableBody(h).children(
        runs.map((run) =>
          TableRow(h, { class: "group/run relative" })
            .key(run.id)
            .children(
              TableCell(h).children(RunStatusLabel(h, run.status)),
              options.automationName !== undefined &&
                TableCell(h, {
                  class: "font-medium text-foreground max-sm:w-full max-sm:max-w-0 sm:max-w-56",
                }).children(
                  h.span.class("block truncate").children(options.automationName(run.automationId)),
                  h.span
                    .class("block text-xs font-normal text-faint tabular-nums sm:hidden")
                    .children(formatShortTime(run.queuedAt)),
                ),
              TableCell(h, { class: idCell }).children(
                h.a
                  .attrs({
                    href: AppRoute.Run.href({ params: { id: run.id } }),
                    title: run.id,
                    "data-run-id": run.id,
                  })
                  // The link covers the row, so the whole row opens the run and shows its focus.
                  .class(
                    "font-mono text-xs text-muted-foreground outline-none group-hover/run:text-foreground after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
                  )
                  .children(h.span.class(idText).children(shortId(run.id))),
              ),
              !compact &&
                TableCell(h, {
                  class: "hidden text-sm text-muted-foreground tabular-nums md:table-cell",
                }).children(`${run.attempt}/${run.maxAttempts}`),
              TableCell(h, {
                class: "text-right text-sm text-muted-foreground tabular-nums",
              }).children(formatDuration(run.startedAt, run.finishedAt)),
              TableCell(h, {
                class: cn(queuedCell, "text-sm text-muted-foreground tabular-nums"),
              })
                .attr("title", formatTimestamp(run.queuedAt))
                .children(formatShortTime(run.queuedAt)),
            ),
        ),
      ),
    );
};
