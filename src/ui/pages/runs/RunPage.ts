/**
 * One run: its automation and status, Cancel or Retry, why it failed (its error
 * and the last lines of stderr), the facts (duration, attempt, exit code,
 * delivery, times, worker), its trace, the live log terminal and the event it
 * was handed. The run is followed (`FollowRun`) until
 * it is finished and its last log chunk and span read.
 */
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { Fact, factGridClass, Loading, panelClass } from "@/components/layout";
import { automationNamer } from "@/components/runs";
import { RunStatusLabel } from "@/components/status";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { formatDuration, formatTimestamp, shortId } from "@/lib/format";
import { Icon } from "@/lib/icon";
import { CircleXIcon, CopyIcon, RotateCcwIcon, StopIcon } from "@/lib/icons";
import { failureMessage } from "@/lib/results";
import { RunId } from "../../../domain/Ids.ts";
import { isFinished, type Run } from "../../../domain/Run.ts";
import { ListAutomations } from "../../automations/ListAutomations.ts";
import { AppRoute } from "../../routes.ts";
import { type FollowedRun, FollowRun } from "../../runs/FollowRun.ts";
import { CancelRun, CopyText, RetryRun } from "./commands.ts";
import { EventWell, lastErrorOutput, LogTerminal, logText, ResultWell } from "./runLogs.ts";
import { TraceWell } from "./runTrace.ts";
import { type Copyable, initModel, RunMessage, RunModel } from "./RunModel.ts";

type H = Html.H<RunMessage>;

const h1Class = "text-2xl font-semibold tracking-[-0.02em] text-balance";

const RunActions = (h: H, run: Run) => {
  if (isFinished(run.status)) {
    const retrying = h.isRunning(RetryRun);
    return Button(h, {
      variant: "outline",
      props: { type: "button", disabled: retrying },
      onPress: RunMessage.ClickedRetry(),
    }).children(Icon(h, RotateCcwIcon, { class: "size-3.5" }), retrying ? "Retrying…" : "Retry");
  }
  const cancelling = h.isRunning(CancelRun) || run.cancelRequested;
  return Button(h, {
    variant: "destructive",
    props: { type: "button", disabled: cancelling },
    onPress: RunMessage.ClickedCancel(),
  }).children(Icon(h, StopIcon, { class: "size-3" }), cancelling ? "Cancelling…" : "Cancel");
};

/** The run id in full, with its copy button. */
const RunIdLine = (h: H, id: RunId) =>
  h.div.class("flex min-w-0 items-center gap-1").children(
    h.span.class("truncate font-mono text-xs text-muted-foreground").children(id),
    Button(h, {
      variant: "ghost",
      size: "icon-xs",
      class: "text-muted-foreground",
      props: { type: "button" },
      onPress: RunMessage.ClickedCopy({ what: "run id" }),
    })
      .attrs({ "aria-label": "Copy run id", title: "Copy run id" })
      .children(Icon(h, CopyIcon)),
  );

const RunHeader = (h: H, run: Run, automationName: string) =>
  h.div.class("flex flex-wrap items-start justify-between gap-x-6 gap-y-4").children(
    h.div.class("flex min-w-0 flex-col gap-1.5").children(
      h.div.class("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1").children(
        h.h1.class(h1Class, "min-w-0").children(
          h.a
            .attr("href", AppRoute.Automation.href({ params: { id: run.automationId } }))
            .class(
              "rounded-sm outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring",
            )
            .children(automationName),
        ),
        RunStatusLabel(h, run.status),
      ),
      RunIdLine(h, run.id),
    ),
    h.div.class("flex items-center gap-2").children(RunActions(h, run)),
  );

const RunFacts = (h: H, run: Run) =>
  h.dl.class(panelClass, factGridClass, "px-5 py-4 lg:grid-cols-4").children(
    Fact(h, "Duration", formatDuration(run.startedAt, run.finishedAt), { mono: false }),
    Fact(h, "Attempt", `${run.attempt} of ${run.maxAttempts}`, { mono: false }),
    Fact(h, "Exit code", run.exitCode === null ? "—" : String(run.exitCode), { mono: false }),
    Fact(
      h,
      "Delivery",
      run.deliveryId === null
        ? "—"
        : h.a
            .attrs({
              href: AppRoute.Deliveries.href({ search: { delivery: run.deliveryId } }),
              title: run.deliveryId,
            })
            .class("hover:underline")
            .children(shortId(run.deliveryId)),
    ),
    Fact(h, "Queued", formatTimestamp(run.queuedAt), { mono: false }),
    Fact(h, "Started", formatTimestamp(run.startedAt), { mono: false }),
    Fact(h, "Finished", formatTimestamp(run.finishedAt), { mono: false }),
    Fact(h, "Worker", run.workerId ?? "—"),
  );

/** Why the run failed: its error, then what the workflow last wrote to stderr. */
const RunErrorCallout = (h: H, error: string, output: string) =>
  Alert(h, {
    variant: "destructive",
    class: "border-destructive/40 bg-destructive/[0.08] px-4 py-3.5",
  })
    .attr("role", "note")
    .children(
      Icon(h, CircleXIcon, { class: "size-4" }),
      AlertTitle(h, { class: "text-sm" }).children("Run error"),
      AlertDescription(h, {
        class: "font-mono text-[13px] leading-5 whitespace-pre-wrap text-foreground!",
      }).children(error),
      output !== "" &&
        h.div
          .class("col-start-2 mt-3 flex min-w-0 flex-col gap-1.5")
          .children(
            h.h2.class("text-sm font-medium text-foreground").children("Last error output"),
            h.pre
              .attr("aria-label", "last error output")
              .class(
                "rounded-md border border-border bg-background px-3 py-2.5 font-mono text-[13px] leading-5 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]",
              )
              .children(output),
          ),
    );

const RunBody = (h: H, model: RunModel, followed: FollowedRun, automationName: string) => {
  const { run } = followed;
  return [
    RunHeader(h, run, automationName),
    model.actionError !== null && ErrorAlert(h).children(model.actionError),
    run.error !== null && RunErrorCallout(h, run.error, lastErrorOutput(followed.logs)),
    RunFacts(h, run),
    followed.spans.length > 0 && TraceWell(h, followed.spans, model.openSpan),
    LogTerminal(h, followed, model.wrap),
    run.result !== null && ResultWell(h, run),
    EventWell(h, run),
  ];
};

const copiedTitle: Record<Copyable, string> = {
  "run id": "Copied the run id",
  logs: "Copied the logs",
};

const RunDef = Html.component({
  name: "RunPage",
  props: Schema.Struct({ id: RunId }),
  model: RunModel,
  message: RunMessage,
  queries: {
    run: { query: FollowRun, args: ({ props }) => ({ id: props.id }) },
    /** To name the run's automation. */
    automations: { query: ListAutomations, args: () => ({}) },
  },
});

/** The page as defined, requiring its Commands and queries. Tests resolve them by hand. */
export const RunPageNoDeps = RunDef.make({
  init: () => initModel(),
  update: {
    ClickedCancel: ($) => $.evolve({ actionError: null }).run(CancelRun.make({ id: $.props.id })),
    SucceededCancel: ($, { run }) =>
      $.send(
        ToastProvider,
        toast.success({
          id: `cancel-${run.id}`,
          title: run.status === "cancelled" ? "Run cancelled" : "Cancel requested",
        }),
      ),
    FailedCancel: ($, { reason }) =>
      $.evolve({ actionError: `Couldn't cancel the run: ${reason}` }),
    ClickedRetry: ($) => $.evolve({ actionError: null }).run(RetryRun.make({ id: $.props.id })),
    SucceededRetry: ($, { run }) =>
      $.send(ToastProvider, toast.success({ id: `retry-${run.id}`, title: "Retry queued" })).run(
        Router.push(AppRoute, AppRoute.Run({ params: { id: run.id } })).pipe(Command.asNoop),
      ),
    FailedRetry: ($, { reason }) => $.evolve({ actionError: `Couldn't retry the run: ${reason}` }),
    ClickedCopy: ($, { what }) => {
      const text =
        what === "run id"
          ? $.props.id
          : logText(AsyncResult.getOrElse($.queries.run, () => null)?.logs ?? []);
      return $.evolve({ actionError: null }).run(
        CopyText.make({ text }).pipe(Command.map((copied) => RunMessage.Copied({ what, copied }))),
      );
    },
    Copied: ($, { what, copied }) =>
      copied
        ? $.send(ToastProvider, toast.success({ id: `copied-${what}`, title: copiedTitle[what] }))
        : $.evolve({
            actionError: `Couldn't copy the ${what}: the browser refused the clipboard.`,
          }),
    ToggledWrap: ($, { pressed }) => $.evolve({ wrap: pressed }),
    ToggledSpan: ($, { key }) => $.evolve({ openSpan: $.model.openSpan === key ? null : key }),
  },
  head: ($) => [Head.title(`Run ${shortId($.props.id)}`)],
  view: (h, model) => {
    const result = h.queries.run;
    const automationName = automationNamer(AsyncResult.getOrElse(h.queries.automations, () => []));
    const followed = AsyncResult.value(result);
    const error = failureMessage(result);
    return h.div
      .class("flex flex-col gap-6")
      .children(
        Option.isNone(followed) &&
          h.div
            .class("flex min-w-0 flex-col gap-1.5")
            .children(h.h1.class(h1Class).children("Run"), RunIdLine(h, h.props.id)),
        AsyncResult.isInitial(result) && Loading(h, "Loading run…"),
        error !== null && ErrorAlert(h).children(`Couldn't read this run: ${error}`),
        Option.isSome(followed) &&
          RunBody(h, model, followed.value, automationName(followed.value.run.automationId)),
      );
  },
});

/** The page with its Commands and queries provided; they need `AutoClient`. */
export const RunPage = RunPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(FollowRun.layer, ListAutomations.layer, CancelRun.layer, RetryRun.layer),
  ),
);
