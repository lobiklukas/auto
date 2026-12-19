/**
 * The automations list: one ruled row per automation with its last run's
 * status, its workflow and policy, its webhook, the strip of its recent runs,
 * and its actions (run now, copy the webhook URL, edit, deliveries, delete).
 * The "Run now" form opens under the row it was opened on.
 */
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { codeChipClass, Loading, ruledListClass } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Icon } from "@/components/ui/icon";
import { runStatusLook, StatusGlyph, toneFill } from "@/components/ui/status";
import { formatTimestamp } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AutoClientError } from "../../../client/AutoClient.ts";
import type { Automation } from "../../../domain/Automation.ts";
import type { AutomationId } from "../../../domain/Ids.ts";
import type { Run } from "../../../domain/Run.ts";
import { apiPaths } from "../../../routes.ts";
import { AppRoute } from "../../routes.ts";
import type { FollowedRun } from "../../runs/FollowRun.ts";
import { DeleteAutomation } from "./commands.ts";
import { OverviewMessage, type OverviewModel, type OverviewRoute } from "./OverviewModel.ts";
import { RunNowForm } from "./RunNowForm.ts";

type H = Html.H<OverviewMessage>;

/** The page's route and what its queries hold. */
export type OverviewData = {
  readonly route: OverviewRoute;
  readonly automations: AsyncResult.AsyncResult<ReadonlyArray<Automation>, AutoClientError>;
  readonly runs: AsyncResult.AsyncResult<ReadonlyArray<Run>, AutoClientError>;
  /** The newest runs of every automation, for the run strips (the runs list is filtered). */
  readonly recentRuns: ReadonlyArray<Run>;
  readonly run: AsyncResult.AsyncResult<FollowedRun, AutoClientError>;
};

/** How many runs an automation's strip shows, oldest on the left. */
export const STRIP_LENGTH = 16;

const iconButtonClass = cn(buttonClass({ variant: "ghost", size: "icon-sm" }), "[&_svg]:size-4");

const policySummary = (automation: Automation): string =>
  [
    automation.ref === null ? "default branch" : `ref ${automation.ref}`,
    `concurrency ${automation.concurrency}`,
    `${automation.maxAttempts} attempts`,
    `dedupe ${automation.dedupe}`,
  ].join(" · ");

const triggerLabel = (automation: Automation): string =>
  automation.trigger.kind === "sentry"
    ? "Sentry"
    : automation.trigger.tokenSecret === undefined
      ? "HTTP"
      : "HTTP · token";

/** The runs of one automation, newest first, as the strip and the status glyph read them. */
const runsOf = (runs: ReadonlyArray<Run>, id: AutomationId): ReadonlyArray<Run> =>
  runs.filter((run) => run.automationId === id);

/** Delete asks first: it also cancels the automation's queued runs. */
const DeleteControls = (h: H, model: OverviewModel, automation: Automation) => {
  if (model.confirmingDelete === automation.id) {
    return [
      Button(h, {
        variant: "destructive",
        size: "sm",
        props: { type: "button" },
        onPress: OverviewMessage.ConfirmedDeleteAutomation({
          id: automation.id,
          name: automation.name,
        }),
      })
        .attr("aria-label", `Confirm delete ${automation.name}`)
        .children(Icon(h, "trash").class("size-3.5"), "Confirm delete"),
      Button(h, {
        variant: "ghost",
        size: "sm",
        props: { type: "button" },
        onPress: OverviewMessage.ClickedKeepAutomation(),
      })
        .attr("aria-label", `Keep ${automation.name}`)
        .children("Keep"),
    ];
  }
  const deleting = h.isRunning(DeleteAutomation);
  return [
    Button(h, {
      variant: "ghost",
      size: "icon-sm",
      props: { type: "button", disabled: deleting },
      onPress: OverviewMessage.ClickedDeleteAutomation({ id: automation.id }),
    })
      .class("hover:bg-destructive/10 hover:text-destructive")
      .attrs({ "aria-label": `Delete ${automation.name}`, title: "Delete" })
      .children(Icon(h, "trash")),
  ];
};

/** The automation's recent runs, oldest → newest; each bar links to its run. Empty slots keep the width. */
const RunStrip = (h: H, data: OverviewData, runs: ReadonlyArray<Run>) => {
  const shown = runs.slice(0, STRIP_LENGTH).toReversed();
  const empty = STRIP_LENGTH - shown.length;
  return h.div
    .attr("aria-label", `${runs.length === 0 ? "No" : `Last ${shown.length}`} runs`)
    .attr("role", "group")
    .class("flex h-6 items-end gap-[3px]")
    .children(
      Array.from({ length: empty }, (_, index) =>
        h.span
          .key(`empty-${index}`)
          .attr("aria-hidden", "true")
          .class("h-full w-1.5 rounded-[2px] bg-white/[0.05]"),
      ),
      shown.map((run) => {
        const look = runStatusLook[run.status];
        const selected = data.route.search.run === run.id;
        return h.a
          .key(run.id)
          .attrs({
            href: AppRoute.Overview.href({ search: { ...data.route.search, run: run.id } }),
            "aria-label": `${look.label} run ${run.id}`,
            title: `${look.label} · ${formatTimestamp(run.queuedAt)}`,
            "data-strip-status": run.status,
          })
          .class(
            "h-full w-1.5 rounded-[2px] outline-none transition-[opacity,transform] duration-150 hover:scale-y-110 focus-visible:ring-2 focus-visible:ring-ring",
            toneFill[look.tone],
            run.status === "running" && "animate-pulse",
            selected
              ? "ring-1 ring-foreground ring-offset-1 ring-offset-background"
              : "opacity-90 hover:opacity-100",
          );
      }),
    );
};

const AutomationRow = (h: H, model: OverviewModel, data: OverviewData, automation: Automation) => {
  const runNowOpen = model.runNowFor === automation.id;
  const runs = runsOf(data.recentRuns, automation.id);
  const last = runs[0];
  const filtered = data.route.search.automation === automation.id;
  const lastLook = last === undefined ? null : runStatusLook[last.status];
  return h.article
    .class("flex flex-col")
    .attr("data-selected", filtered ? "true" : undefined)
    .children(
      h.div
        .class(
          "flex flex-col gap-4 px-4 py-4 transition-colors duration-150 md:flex-row md:items-center md:gap-6 sm:px-5",
          filtered && "bg-white/[0.035]",
        )
        .children(
          h.div.class("flex min-w-0 flex-1 gap-3").children(
            h.span
              .class("mt-[3px] flex size-4 shrink-0 items-center justify-center")
              .attr(
                "title",
                lastLook === null ? "No runs yet" : `Last run ${lastLook.label.toLowerCase()}`,
              )
              .children(
                lastLook === null
                  ? h.span
                      .attr("aria-hidden", "true")
                      .class("size-2 rounded-full border border-faint")
                  : StatusGlyph(h, lastLook),
              ),
            h.div.class("flex min-w-0 flex-1 flex-col gap-1.5").children(
              h.div.class("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1").children(
                h.h3.class("min-w-0 truncate text-sm font-semibold").children(
                  h.a
                    .attr(
                      "href",
                      AppRoute.Overview.href({
                        search: filtered ? {} : { automation: automation.id },
                      }),
                    )
                    .attr("aria-current", filtered ? "true" : undefined)
                    .class(
                      "rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring",
                    )
                    .children(automation.name),
                ),
                Badge(h, { variant: "outline" })
                  .attr("data-trigger", automation.trigger.kind)
                  .children(
                    Icon(h, automation.trigger.kind === "sentry" ? "circleAlert" : "webhook"),
                    triggerLabel(automation),
                  ),
                !automation.enabled && Badge(h, { variant: "secondary" }).children("Disabled"),
              ),
              h.p
                .class(
                  "flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground lg:flex-row lg:items-center lg:gap-3",
                )
                .children(
                  h.span
                    .class("min-w-0 truncate font-mono lg:max-w-[60%] lg:shrink-0")
                    .attr("title", `${automation.repo} · ${automation.autoDir}`)
                    .children(`${automation.repo} · ${automation.autoDir}`),
                  h.span
                    .class("min-w-0 truncate text-faint lg:flex-1")
                    .children(policySummary(automation)),
                ),
              h.div.class("flex min-w-0 flex-wrap items-center gap-1.5").children(
                h.span.class("flex min-w-0 max-w-full items-center gap-1").children(
                  h.code
                    .class("min-w-0 truncate font-mono text-xs text-muted-foreground")
                    .children(`POST ${apiPaths.hook(automation.id)}`),
                  Button(h, {
                    variant: "ghost",
                    size: "icon-xs",
                    props: { type: "button" },
                    onPress: OverviewMessage.ClickedCopyHookUrl({ automationId: automation.id }),
                  })
                    .attrs({
                      "aria-label": `Copy webhook URL of ${automation.name}`,
                      title: "Copy webhook URL",
                    })
                    .children(Icon(h, "copy").class("size-3.5")),
                ),
                automation.env.length > 0 &&
                  h.span.class("mx-1 h-3 w-px bg-border-strong").attr("aria-hidden", "true"),
                automation.env.map((variable, index) =>
                  h.span
                    .key(`${automation.id}-env-${index}`)
                    .class(codeChipClass)
                    .attr("title", "Environment variable")
                    .children(variable.key),
                ),
              ),
            ),
          ),
          h.div
            .class("flex flex-wrap items-center gap-x-5 gap-y-3 pl-7 md:flex-nowrap md:pl-0")
            .children(
              h.div
                .class("flex flex-col items-start gap-1.5 md:items-end")
                .children(
                  RunStrip(h, data, runs),
                  h.span
                    .class("font-mono text-[11px] text-faint tabular-nums")
                    .children(last === undefined ? "no runs yet" : formatTimestamp(last.queuedAt)),
                ),
              h.div.class("ml-auto flex shrink-0 items-center gap-0.5").children(
                Button(h, {
                  variant: "outline",
                  size: "sm",
                  props: { type: "button" },
                  onPress: OverviewMessage.ClickedRunNow({ automationId: automation.id }),
                })
                  .class("mr-1.5")
                  .attr("aria-expanded", runNowOpen ? "true" : "false")
                  .attr("aria-label", `Run now: ${automation.name}`)
                  .children(Icon(h, "play").class("size-3"), "Run now"),
                h.a
                  .class(iconButtonClass)
                  .attrs({
                    href: AppRoute.EditAutomation.href({ params: { id: automation.id } }),
                    "aria-label": `Edit ${automation.name}`,
                    title: "Edit",
                  })
                  .children(Icon(h, "pencil")),
                h.a
                  .class(iconButtonClass)
                  .attrs({
                    href: AppRoute.Deliveries.href({ search: { automation: automation.id } }),
                    "aria-label": `Deliveries of ${automation.name}`,
                    title: "Deliveries",
                  })
                  .children(Icon(h, "inbox")),
                ...DeleteControls(h, model, automation),
              ),
            ),
        ),
      runNowOpen &&
        h.div.class("px-4 pb-4 sm:px-5 md:pl-12").children(
          RunNowForm(h, {
            key: automation.id,
            props: { automation },
            onEmit: {
              Queued: ({ response }) => OverviewMessage.QueuedRunNowForm({ response }),
              RequestedClose: () => OverviewMessage.RequestedCloseRunNowForm(),
            },
          }),
        ),
    );
};

export const AutomationList = (h: H, model: OverviewModel, data: OverviewData) => {
  if (AsyncResult.isInitial(data.automations)) return Loading(h, "Loading automations…");
  const automations = AsyncResult.getOrElse(data.automations, () => []);
  if (automations.length === 0) {
    return Empty(h).children(
      Empty.Media(h, { variant: "icon" }).children(Icon(h, "webhook")),
      Empty.Header(h).children(
        Empty.Title(h).children("No automations yet"),
        Empty.Description(h).children(
          "Create an automation to get a trigger endpoint and run history.",
        ),
      ),
      h.a
        .class(buttonClass({ size: "sm" }))
        .attr("href", AppRoute.NewAutomation.href())
        .children(Icon(h, "plus"), "Create automation"),
    );
  }
  return h.ul.class(ruledListClass).children(
    automations.map((automation) =>
      h.li
        .key(automation.id)
        .attr("data-automation-id", automation.id)
        .children(AutomationRow(h, model, data, automation)),
    ),
  );
};
