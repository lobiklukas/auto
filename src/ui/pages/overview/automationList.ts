/** The automations list: each card with its trigger URL and its actions (run, edit, deliveries, delete). */
import type { Html } from "effect/ui/html";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import type { Automation } from "../../../domain/Automation.ts";
import { apiPaths } from "../../../routes.ts";
import { AppRoute } from "../../routes.ts";
import { LoadAutomations, TriggerRun } from "./commands.ts";
import { OverviewMessage, type OverviewModel } from "./OverviewModel.ts";

type H = Html.H<OverviewMessage>;

const linkClass = buttonClass({ variant: "outline", size: "sm" });

const policySummary = (automation: Automation): string =>
  [
    automation.ref === null ? "default branch" : `ref ${automation.ref}`,
    `concurrency ${automation.concurrency}`,
    `${automation.maxAttempts} attempts`,
    `dedupe ${automation.dedupe}`,
  ].join(" · ");

const AutomationCard = (h: H, automation: Automation) => {
  const triggering = h.isRunning(TriggerRun, { automationId: automation.id });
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
          // A Sentry hook needs a body signed with the client secret, which the UI never holds.
          automation.trigger.kind === "http" &&
            Button(h, {
              variant: "outline",
              size: "sm",
              props: { type: "button", disabled: triggering },
              onPress: OverviewMessage.ClickedTriggerRun({ automationId: automation.id }),
            })
              .attr("aria-busy", triggering ? "true" : undefined)
              .children(triggering ? "Queueing…" : "Run now"),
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
          Button(h, {
            variant: "destructive",
            size: "sm",
            props: { type: "button" },
            onPress: OverviewMessage.ClickedDeleteAutomation({ id: automation.id }),
          }).children("Delete"),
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
      h.div
        .class("flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2")
        .children(
          h.span
            .class("shrink-0 text-xs font-medium text-muted-foreground")
            .children(`Trigger (${automation.trigger.kind})`),
          h.code
            .class("break-all font-mono text-xs")
            .children(`POST ${apiPaths.hook(automation.id)}`),
        ),
    );
};

export const AutomationList = (h: H, model: OverviewModel) => {
  if (h.isRunning(LoadAutomations) && model.automations.length === 0) {
    return h.p.class("text-sm text-muted-foreground").children("Loading automations…");
  }
  if (model.automations.length === 0) {
    return Empty(h).children(
      Empty.Header(h).children(
        Empty.Title(h).children("No automations yet"),
        Empty.Description(h).children(
          "Create an automation to get a trigger endpoint and run history.",
        ),
      ),
    );
  }
  return h.ul
    .class("flex flex-col gap-3")
    .children(
      model.automations.map((automation) =>
        h.li
          .key(automation.id)
          .attr("data-automation-id", automation.id)
          .children(AutomationCard(h, automation)),
      ),
    );
};
