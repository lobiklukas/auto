/** The runs section: the filtered run list and the selected run's detail with its live logs. */
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { formatDuration, formatEvent, formatTimestamp } from "@/lib/format";
import { failureMessage, isLoading, valueOr } from "@/lib/results";
import { AutomationId } from "../../../domain/Ids.ts";
import { isFinished, type Run, type RunLogChunk, type RunStatus } from "../../../domain/Run.ts";
import type { FollowedRun } from "../../runs/FollowRun.ts";
import type { OverviewData } from "./automationList.ts";
import { CancelRun, RetryRun } from "./commands.ts";
import { OverviewMessage, type OverviewModel } from "./OverviewModel.ts";

type H = Html.H<OverviewMessage>;

const statusLabel: Record<RunStatus, string> = {
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
};

const statusVariant: Record<RunStatus, BadgeVariant> = {
  queued: "outline",
  running: "secondary",
  succeeded: "default",
  failed: "destructive",
  cancelled: "ghost",
  interrupted: "destructive",
};

const StatusBadge = (h: H, status: RunStatus) =>
  Badge(h, { variant: statusVariant[status] })
    .attr("data-status", status)
    .children(statusLabel[status]);

const streamClass: Record<RunLogChunk["stream"], string> = {
  stdout: "",
  stderr: "text-destructive",
  system: "text-muted-foreground",
};

const preClass =
  "overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-muted/60 p-3 font-mono text-xs";

const RunList = (h: H, data: OverviewData, automationName: (id: AutomationId) => string) => {
  if (isLoading(data.runs)) {
    return h.p.class("text-sm text-muted-foreground").children("Loading runs…");
  }
  const runs = valueOr(data.runs, []);
  if (runs.length === 0) {
    return Empty(h).children(
      Empty.Header(h).children(
        Empty.Title(h).children("No runs yet"),
        Empty.Description(h).children("Trigger an automation with “Run now” to see a run here."),
      ),
    );
  }
  return h.ul
    .class("flex flex-col gap-2")
    .attr("aria-label", "Run history")
    .children(
      runs.map((run) => {
        const selected = run.id === data.route.search.run;
        return h.li.key(run.id).children(
          h.button
            .attr("type", "button")
            .attr("data-run-id", run.id)
            .attr("aria-pressed", selected ? "true" : "false")
            .class(
              "w-full rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              selected ? "border-primary bg-primary/5" : "border-border bg-card hover:bg-muted/50",
            )
            .on("click", OverviewMessage.ClickedRun({ id: run.id }))
            .children(
              h.div
                .class("flex items-center justify-between gap-2")
                .children(
                  h.div
                    .class("flex min-w-0 items-center gap-2")
                    .children(
                      StatusBadge(h, run.status),
                      h.span
                        .class("truncate text-sm font-medium")
                        .children(automationName(run.automationId)),
                    ),
                  h.span
                    .class("shrink-0 font-mono text-xs text-muted-foreground")
                    .children(formatDuration(run.startedAt, run.finishedAt)),
                ),
              h.p
                .class("mt-1 font-mono text-xs text-muted-foreground")
                .children(formatTimestamp(run.queuedAt)),
            ),
        );
      }),
    );
};

const RunActions = (h: H, run: Run) => {
  if (isFinished(run.status)) {
    const retrying = h.isRunning(RetryRun);
    return Button(h, {
      variant: "outline",
      size: "sm",
      props: { type: "button", disabled: retrying },
      onPress: OverviewMessage.ClickedRetryRun({ id: run.id }),
    }).children(retrying ? "Retrying…" : "Retry");
  }
  const cancelling = h.isRunning(CancelRun) || run.cancelRequested;
  return Button(h, {
    variant: "destructive",
    size: "sm",
    props: { type: "button", disabled: cancelling },
    onPress: OverviewMessage.ClickedCancelRun({ id: run.id }),
  }).children(cancelling ? "Cancelling…" : "Cancel");
};

const Fact = (h: H, label: string, value: string, mono = true) =>
  h.div.children(
    h.dt.class("text-muted-foreground").children(label),
    h.dd.class(mono ? "font-mono" : "font-medium").children(value),
  );

const Logs = (h: H, { logs, done }: FollowedRun) =>
  h.div.class("flex flex-col gap-1").children(
    h.h4.class("text-sm font-medium").children(done ? "Logs" : "Logs (live)"),
    h.pre
      .attr("aria-label", "logs")
      .attr("aria-live", done ? undefined : "polite")
      .class(preClass)
      .children(
        logs.length === 0
          ? done
            ? "(no output)"
            : "Waiting for output…"
          : logs.map((chunk) =>
              h.span
                .key(`log-${chunk.seq}`)
                .attr("data-stream", chunk.stream)
                .class(streamClass[chunk.stream])
                .children(chunk.text),
            ),
      ),
  );

const RunDetail = (
  h: H,
  model: OverviewModel,
  followed: FollowedRun | undefined,
  automationName: (id: AutomationId) => string,
) => {
  if (followed === undefined) {
    return h.section
      .attr("aria-label", "Run detail")
      .class("rounded-xl border border-border bg-card p-4 shadow-card")
      .children(
        h.h3.class("text-base font-medium").children("Run detail"),
        h.p
          .class("mt-2 text-sm text-muted-foreground")
          .children("Select a run to see its logs, exit code and event."),
      );
  }
  const { run } = followed;
  return h.section
    .attr("aria-label", "Run detail")
    .class("flex flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-card")
    .children(
      h.div
        .class("flex flex-wrap items-center justify-between gap-2")
        .children(
          h.div
            .class("min-w-0")
            .children(
              h.h3.class("truncate text-base font-medium").children("Run detail"),
              h.p.class("truncate font-mono text-xs text-muted-foreground").children(run.id),
            ),
          h.div
            .class("flex items-center gap-2")
            .children(StatusBadge(h, run.status), RunActions(h, run)),
        ),
      h.dl
        .class("grid grid-cols-2 gap-x-4 gap-y-2 text-sm")
        .children(
          Fact(h, "Automation", automationName(run.automationId), false),
          Fact(h, "Queued", formatTimestamp(run.queuedAt)),
          Fact(h, "Started", formatTimestamp(run.startedAt)),
          Fact(h, "Duration", formatDuration(run.startedAt, run.finishedAt)),
          Fact(h, "Attempt", `${run.attempt} of ${run.maxAttempts}`),
          Fact(h, "Exit code", run.exitCode === null ? "—" : String(run.exitCode)),
        ),
      run.error !== null &&
        h.p
          .attr("role", "alert")
          .class(
            "rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive",
          )
          .children(run.error),
      model.runError !== null &&
        h.p.attr("role", "alert").class("text-sm text-destructive").children(model.runError),
      Logs(h, followed),
      h.div
        .class("flex flex-col gap-1")
        .children(
          h.h4.class("text-sm font-medium").children("Event"),
          h.pre.attr("aria-label", "event").class(preClass).children(formatEvent(run.event)),
        ),
    );
};

const toRunFilter = (value: string) =>
  OverviewMessage.ChangedRunFilter({
    automationId: Option.getOrNull(Schema.decodeUnknownOption(AutomationId)(value)),
  });

/** The selected run's detail: loading, why it could not be read, or the run as followed. */
const SelectedRun = (
  h: H,
  model: OverviewModel,
  data: OverviewData,
  automationName: (id: AutomationId) => string,
) => {
  if (data.route.search.run === undefined) return RunDetail(h, model, undefined, automationName);
  if (isLoading(data.run))
    return h.p.class("text-sm text-muted-foreground").children("Loading run…");
  const followed = AsyncResult.value(data.run);
  const error = failureMessage(data.run);
  return h.div
    .class("flex flex-col gap-2")
    .children(
      error !== null && h.p.attr("role", "alert").class("text-sm text-destructive").children(error),
      Option.isSome(followed) && RunDetail(h, model, followed.value, automationName),
    );
};

export const RunsSection = (h: H, model: OverviewModel, data: OverviewData) => {
  const automations = valueOr(data.automations, []);
  const automationName = (id: AutomationId): string =>
    automations.find((automation) => automation.id === id)?.name ?? id;
  const filter = data.route.search.automation ?? null;
  const refreshing = AsyncResult.isWaiting(data.runs);
  const listError = failureMessage(data.runs);
  return h.section
    .attr("aria-label", "Runs")
    .class("flex flex-col gap-4")
    .children(
      h.div.class("flex flex-wrap items-center justify-between gap-3").children(
        h.h2.class("text-lg font-medium").children("Runs"),
        h.div.class("flex items-center gap-2").children(
          h.label
            .attr("for", "run-filter")
            .class("text-sm text-muted-foreground")
            .children("Filter by automation"),
          h.select
            .id("run-filter")
            .class("h-8 rounded-lg border border-border bg-card px-2 text-sm")
            .value(filter ?? "")
            .on("change", ({ value }) => toRunFilter(value))
            .children(
              h.option
                .attr("value", "")
                .selected(filter === null)
                .children("All automations"),
              automations.map((automation) =>
                h.option
                  .key(automation.id)
                  .attr("value", automation.id)
                  .selected(filter === automation.id)
                  .children(automation.name),
              ),
            ),
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { type: "button", disabled: refreshing },
            onPress: OverviewMessage.ClickedRefreshRuns(),
          }).children(refreshing ? "Refreshing…" : "Refresh"),
        ),
      ),
      listError !== null &&
        h.p.attr("role", "alert").class("text-sm text-destructive").children(listError),
      h.div
        .class("grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]")
        .children(
          h.div.class("min-w-0").children(RunList(h, data, automationName)),
          h.div.class("min-w-0").children(SelectedRun(h, model, data, automationName)),
        ),
    );
};
