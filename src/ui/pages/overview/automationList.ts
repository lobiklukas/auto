/**
 * The automations list: each card with its webhook path and its actions (run
 * now, copy the webhook URL, edit, deliveries, delete), and the "Run now"
 * form under the card it was opened on.
 */
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import type { AutoClientError } from "../../../client/AutoClient.ts";
import type { Automation } from "../../../domain/Automation.ts";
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
  readonly run: AsyncResult.AsyncResult<FollowedRun, AutoClientError>;
};

const linkClass = buttonClass({ variant: "outline", size: "sm" });

const policySummary = (automation: Automation): string =>
  [
    automation.ref === null ? "default branch" : `ref ${automation.ref}`,
    `concurrency ${automation.concurrency}`,
    `${automation.maxAttempts} attempts`,
    `dedupe ${automation.dedupe}`,
  ].join(" · ");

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
        .children("Confirm delete"),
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
      variant: "destructive",
      size: "sm",
      props: { type: "button", disabled: deleting },
      onPress: OverviewMessage.ClickedDeleteAutomation({ id: automation.id }),
    })
      .attr("aria-label", `Delete ${automation.name}`)
      .children("Delete"),
  ];
};

const AutomationCard = (h: H, model: OverviewModel, automation: Automation) => {
  const runNowOpen = model.runNowFor === automation.id;
  return h.article
    .class("rounded-xl border border-border bg-card p-4 shadow-card flex flex-col gap-3")
    .children(
      h.div.class("flex items-start justify-between gap-3").children(
        h.div
          .class("min-w-0")
          .children(
            h.h3.class("truncate text-base font-medium").children(automation.name),
            h.p
              .class("mt-1 break-all font-mono text-xs text-muted-foreground")
              .children(`${automation.repo} · ${automation.autoDir}`),
            h.p.class("mt-1 text-xs text-muted-foreground").children(policySummary(automation)),
          ),
        h.div.class("flex shrink-0 flex-wrap justify-end gap-2").children(
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { type: "button" },
            onPress: OverviewMessage.ClickedRunNow({ automationId: automation.id }),
          })
            .attr("aria-expanded", runNowOpen ? "true" : "false")
            .attr("aria-label", `Run now: ${automation.name}`)
            .children("Run now"),
          h.a
            .class(linkClass)
            .attr("href", AppRoute.EditAutomation.href({ params: { id: automation.id } }))
            .attr("aria-label", `Edit ${automation.name}`)
            .children("Edit"),
          h.a
            .class(linkClass)
            .attr("href", AppRoute.Deliveries.href({ search: { automation: automation.id } }))
            .attr("aria-label", `Deliveries of ${automation.name}`)
            .children("Deliveries"),
          ...DeleteControls(h, model, automation),
        ),
      ),
      h.div
        .class("flex flex-wrap items-center gap-2")
        .children(
          !automation.enabled && Badge(h, { variant: "secondary" }).children("Disabled"),
          automation.env.length === 0
            ? h.span.class("text-xs text-muted-foreground").children("No environment variables")
            : automation.env.map((variable, index) =>
                h.span
                  .key(`${automation.id}-env-${index}`)
                  .children(
                    Badge(h, { variant: "outline" }).class("font-mono").children(variable.key),
                  ),
              ),
        ),
      h.div.class("flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 px-3 py-2").children(
        h.span
          .class("shrink-0 text-xs font-medium text-muted-foreground")
          .children(`Trigger (${automation.trigger.kind})`),
        h.code
          .class("min-w-0 flex-1 break-all font-mono text-xs")
          .children(`POST ${apiPaths.hook(automation.id)}`),
        Button(h, {
          variant: "ghost",
          size: "sm",
          props: { type: "button" },
          onPress: OverviewMessage.ClickedCopyHookUrl({ automationId: automation.id }),
        })
          .attr("aria-label", `Copy webhook URL of ${automation.name}`)
          .children("Copy webhook URL"),
      ),
      runNowOpen &&
        RunNowForm(h, {
          key: automation.id,
          props: { automation },
          onEmit: {
            Queued: ({ response }) => OverviewMessage.QueuedRunNowForm({ response }),
            RequestedClose: () => OverviewMessage.RequestedCloseRunNowForm(),
          },
        }),
    );
};

export const AutomationList = (h: H, model: OverviewModel, data: OverviewData) => {
  if (AsyncResult.isInitial(data.automations)) {
    return h.p.class("text-sm text-muted-foreground").children("Loading automations…");
  }
  const automations = AsyncResult.getOrElse(data.automations, () => []);
  if (automations.length === 0) {
    return Empty(h).children(
      Empty.Header(h).children(
        Empty.Title(h).children("No automations yet"),
        Empty.Description(h).children(
          "Create an automation to get a trigger endpoint and run history.",
        ),
      ),
    );
  }
  return h.ul.class("flex flex-col gap-3").children(
    automations.map((automation) =>
      h.li
        .key(automation.id)
        .attr("data-automation-id", automation.id)
        .children(AutomationCard(h, model, automation)),
    ),
  );
};
