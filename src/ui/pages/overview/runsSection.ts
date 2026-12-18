/** The runs section: the filtered run list and the selected run's detail with its live logs. */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import {
  AutomationFilter,
  ListDetailSection,
  ListItemLink,
  nameOfAutomation,
} from "@/components/ListDetailSection";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { formatDuration, formatEvent, formatTimestamp } from "@/lib/format";
import { failureMessage } from "@/lib/results";
import type { AutomationId } from "../../../domain/Ids.ts";
import { isFinished, type Run, type RunLogChunk, type RunStatus } from "../../../domain/Run.ts";
import { AppRoute } from "../../routes.ts";
import type { FollowedRun } from "../../runs/FollowRun.ts";
import { RefreshRuns } from "../../runs/ListRuns.ts";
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
  if (AsyncResult.isInitial(data.runs)) {
    return h.p.class("text-sm text-muted-foreground").children("Loading runs…");
  }
  const runs = AsyncResult.getOrElse(data.runs, () => []);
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
      runs.map((run) =>
        h.li.key(run.id).children(
          ListItemLink(h, {
            href: AppRoute.Overview.href({ search: { ...data.route.search, run: run.id } }),
            selected: run.id === data.route.search.run,
          })
            .attr("data-run-id", run.id)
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
        ),
      ),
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
  runError: string | null,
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
      runError !== null && Alert(h).children(runError),
      Logs(h, followed),
      h.div
        .class("flex flex-col gap-1")
        .children(
          h.h4.class("text-sm font-medium").children("Event"),
          h.pre.attr("aria-label", "event").class(preClass).children(formatEvent(run.event)),
        ),
    );
};

/** The selected run's detail: loading, why it could not be read, or the run as followed. */
const SelectedRun = (
  h: H,
  model: OverviewModel,
  data: OverviewData,
  automationName: (id: AutomationId) => string,
) => {
  const selected = data.route.search.run;
  if (selected === undefined) return RunDetail(h, null, undefined, automationName);
  if (AsyncResult.isInitial(data.run)) {
    return h.p.class("text-sm text-muted-foreground").children("Loading run…");
  }
  const followed = AsyncResult.value(data.run);
  const error = failureMessage(data.run);
  const runError = model.runError?.run === selected ? model.runError.reason : null;
  return h.div
    .class("flex flex-col gap-2")
    .children(
      error !== null && Alert(h).children(error),
      Option.isSome(followed) && RunDetail(h, runError, followed.value, automationName),
    );
};

export const RunsSection = (h: H, model: OverviewModel, data: OverviewData) => {
  const automations = AsyncResult.getOrElse(data.automations, () => []);
  const automationName = nameOfAutomation(automations);
  return ListDetailSection(h, {
    title: "Runs",
    filter: AutomationFilter(h, {
      id: "run-filter",
      automations,
      selected: data.route.search.automation ?? null,
      onChange: (automationId) => OverviewMessage.ChangedRunFilter({ automationId }),
    }),
    refreshing: h.isRunning(RefreshRuns),
    onRefresh: OverviewMessage.ClickedRefreshRuns(),
    listError: failureMessage(data.runs),
    list: [RunList(h, data, automationName)],
    detail: [SelectedRun(h, model, data, automationName)],
  });
};
