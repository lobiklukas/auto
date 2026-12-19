/** The runs section: the filtered run list and the selected run's detail with its live logs. */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Fact, factGridClass, Loading, panelClass } from "@/components/layout";
import {
  AutomationFilter,
  ListDetailSection,
  ListItemLink,
  listClass,
  nameOfAutomation,
} from "@/components/ListDetailSection";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Icon } from "@/components/ui/icon";
import { RunStatusLabel } from "@/components/ui/status";
import { formatDuration, formatEvent, formatTimestamp } from "@/lib/format";
import { failureMessage } from "@/lib/results";
import type { AutomationId } from "../../../domain/Ids.ts";
import { isFinished, type Run, type RunLogChunk } from "../../../domain/Run.ts";
import { AppRoute } from "../../routes.ts";
import type { FollowedRun } from "../../runs/FollowRun.ts";
import { RefreshRuns } from "../../runs/ListRuns.ts";
import type { OverviewData } from "./automationList.ts";
import { CancelRun, RetryRun } from "./commands.ts";
import { OverviewMessage, type OverviewModel } from "./OverviewModel.ts";

type H = Html.H<OverviewMessage>;

/** A black terminal well with a header strip: the run's logs and its event. */
const wellClass = "overflow-hidden rounded-md border border-border bg-background";
const wellHeaderClass =
  "flex h-9 items-center justify-between gap-3 border-b border-border bg-card px-3";
const wellTitleClass = "flex items-center gap-2 text-xs font-medium text-muted-foreground";

const RunList = (h: H, data: OverviewData, automationName: (id: AutomationId) => string) => {
  if (AsyncResult.isInitial(data.runs)) return Loading(h, "Loading runs…");
  const runs = AsyncResult.getOrElse(data.runs, () => []);
  if (runs.length === 0) {
    return Empty(h).children(
      Empty.Media(h, { variant: "icon" }).children(Icon(h, "terminal")),
      Empty.Header(h).children(
        Empty.Title(h).children("No runs yet"),
        Empty.Description(h).children("Trigger an automation with “Run now” to see a run here."),
      ),
    );
  }
  return h.ul
    .class(listClass)
    .attr("aria-label", "Run history")
    .children(
      runs.map((run) =>
        h.li.key(run.id).children(
          ListItemLink(h, {
            href: AppRoute.Overview.href({ search: { ...data.route.search, run: run.id } }),
            selected: run.id === data.route.search.run,
          })
            .attr("data-run-id", run.id)
            .class("grid grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-x-3")
            .children(
              RunStatusLabel(h, run.status),
              h.div
                .class("flex min-w-0 flex-col gap-0.5")
                .children(
                  h.span
                    .class("truncate text-sm font-medium text-foreground")
                    .children(automationName(run.automationId)),
                  h.span
                    .class("truncate font-mono text-[11px] text-faint tabular-nums")
                    .children(formatTimestamp(run.queuedAt)),
                ),
              h.span
                .class("shrink-0 font-mono text-xs text-muted-foreground tabular-nums")
                .children(formatDuration(run.startedAt, run.finishedAt)),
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
    }).children(Icon(h, "rotate").class("size-3.5"), retrying ? "Retrying…" : "Retry");
  }
  const cancelling = h.isRunning(CancelRun) || run.cancelRequested;
  return Button(h, {
    variant: "destructive",
    size: "sm",
    props: { type: "button", disabled: cancelling },
    onPress: OverviewMessage.ClickedCancelRun({ id: run.id }),
  }).children(Icon(h, "square").class("size-3"), cancelling ? "Cancelling…" : "Cancel");
};

type LogLine = {
  readonly key: string;
  readonly stream: RunLogChunk["stream"];
  readonly text: string;
};

/** One row per line: a chunk's text split at newlines, the trailing newline dropped. */
const linesOf = (logs: ReadonlyArray<RunLogChunk>): ReadonlyArray<LogLine> =>
  logs.flatMap((chunk) => {
    const parts = chunk.text.split("\n");
    if (parts.length > 1 && parts.at(-1) === "") parts.pop();
    return parts.map((text, index) => ({
      key: `log-${chunk.seq}-${index}`,
      stream: chunk.stream,
      text,
    }));
  });

const Logs = (h: H, { logs, done }: FollowedRun) => {
  const lines = linesOf(logs);
  return h.div.class(wellClass).children(
    h.div
      .class(wellHeaderClass)
      .children(
        h.h4
          .class(wellTitleClass)
          .children(Icon(h, "terminal").class("size-3.5"), done ? "Logs" : "Logs (live)"),
        h.span
          .class("flex items-center gap-1.5 font-mono text-[11px] text-faint tabular-nums")
          .children(
            !done &&
              h.span
                .attr("aria-hidden", "true")
                .class("size-1.5 rounded-full bg-warning animate-pulse-ring"),
            done ? `${lines.length} ${lines.length === 1 ? "line" : "lines"}` : "streaming",
          ),
      ),
    // `flex-col-reverse` keeps the scroll anchored to the newest line while output streams in.
    h.div.class("flex max-h-[30rem] min-h-24 flex-col-reverse overflow-auto").children(
      h.pre
        .attr("aria-label", "logs")
        .attr("aria-live", done ? undefined : "polite")
        .class("log-lines py-3 font-mono text-[12.5px] leading-5 text-foreground")
        .children(
          lines.length === 0
            ? h.span
                .class("block px-4 text-muted-foreground")
                .children(done ? "(no output)" : "Waiting for output…")
            : lines.map((line) =>
                h.span
                  .key(line.key)
                  .attr("data-stream", line.stream)
                  .class("log-line")
                  .children(line.text === "" ? " " : line.text),
              ),
          !done &&
            lines.length > 0 &&
            h.span
              .attr("aria-hidden", "true")
              .class(
                "ml-[3.25rem] inline-block h-4 w-2 translate-y-0.5 bg-foreground/70 animate-caret",
              ),
        ),
    ),
  );
};

const RunDetail = (
  h: H,
  runError: string | null,
  followed: FollowedRun | undefined,
  automationName: (id: AutomationId) => string,
) => {
  if (followed === undefined) {
    return h.section
      .attr("aria-label", "Run detail")
      .class(panelClass, "flex flex-col items-center gap-2 px-6 py-16 text-center")
      .children(
        h.span
          .class(
            "mb-2 flex size-9 items-center justify-center rounded-md border border-border-strong bg-raised text-muted-foreground",
          )
          .children(Icon(h, "terminal")),
        h.h3.class("text-sm font-medium").children("Run detail"),
        h.p
          .class("max-w-xs text-[13px] text-muted-foreground text-pretty")
          .children("Select a run to see its logs, exit code and event."),
      );
  }
  const { run } = followed;
  return h.section
    .attr("aria-label", "Run detail")
    .class(panelClass, "flex flex-col")
    .children(
      h.div
        .class("flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4")
        .children(
          h.div
            .class("flex min-w-0 flex-col gap-1")
            .children(
              h.h3.class("text-sm font-semibold").children("Run detail"),
              h.p.class("truncate font-mono text-xs text-muted-foreground").children(run.id),
            ),
          h.div
            .class("flex items-center gap-3")
            .children(RunStatusLabel(h, run.status), RunActions(h, run)),
        ),
      h.dl.class(factGridClass, "px-5 py-4").children(
        Fact(
          h,
          "Automation",
          h.a
            .attr(
              "href",
              AppRoute.Overview.href({ search: { automation: run.automationId, run: run.id } }),
            )
            .class("hover:underline")
            .children(automationName(run.automationId)),
          { mono: false },
        ),
        Fact(h, "Attempt", `${run.attempt} of ${run.maxAttempts}`),
        Fact(h, "Exit code", run.exitCode === null ? "—" : String(run.exitCode)),
        Fact(h, "Queued", formatTimestamp(run.queuedAt)),
        Fact(h, "Started", formatTimestamp(run.startedAt)),
        Fact(h, "Duration", formatDuration(run.startedAt, run.finishedAt)),
      ),
      h.div
        .class("flex flex-col gap-3 px-5 pb-5")
        .children(
          run.error !== null &&
            h.p
              .attr("role", "alert")
              .class(
                "flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/[0.08] px-3 py-2 font-mono text-[13px] text-destructive",
              )
              .children(Icon(h, "circleX").class("mt-0.5 size-3.5 shrink-0"), run.error),
          runError !== null && Alert(h).children(runError),
          Logs(h, followed),
          h.div
            .class(wellClass)
            .children(
              h.div.class(wellHeaderClass).children(h.h4.class(wellTitleClass).children("Event")),
              h.pre
                .attr("aria-label", "event")
                .class(
                  "max-h-64 overflow-auto px-4 py-3 font-mono text-[12.5px] leading-5 text-muted-foreground",
                )
                .children(formatEvent(run.event)),
            ),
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
    return h.div.class(panelClass, "px-5").children(Loading(h, "Loading run…"));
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
  const runs = AsyncResult.getOrElse(data.runs, () => []);
  return ListDetailSection(h, {
    title: "Runs",
    count: AsyncResult.isSuccess(data.runs) ? runs.length : undefined,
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
