/** The automations column: the list with its "Run now" and "Delete" actions, and the create form. */
import type { Validation } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { fieldDescriptionId, Input, inputClass } from "@/components/ui/input";
import { type Automation, DedupePolicy } from "../../domain/Automation.ts";
import { apiPaths } from "../../routes.ts";
import { AppMessage, type AppModel, AutomationValidation, type FormField } from "../AppModel.ts";
import { CreateAutomation, LoadAutomations, TriggerRun } from "../commands.ts";

type H = Html.H<AppMessage>;

const errorOf = (field: Validation.Field<string>): string | null =>
  field._tag === "Invalid" ? (field.errors[0] ?? null) : null;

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
        h.div.class("flex shrink-0 gap-2").children(
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { type: "button", disabled: triggering },
            onPress: AppMessage.ClickedTriggerRun({ automationId: automation.id }),
          })
            .attr("aria-busy", triggering ? "true" : undefined)
            .children(triggering ? "Queueing…" : "Run now"),
          Button(h, {
            variant: "destructive",
            size: "sm",
            props: { type: "button" },
            onPress: AppMessage.ClickedDeleteAutomation({ id: automation.id }),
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

export const AutomationList = (h: H, model: AppModel) => {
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

const TextField = (
  h: H,
  model: AppModel,
  options: {
    readonly field: Exclude<FormField, "dedupe">;
    readonly id: string;
    readonly label: string;
    readonly placeholder?: string;
  },
) => {
  const validated = AutomationValidation.validate(model.form);
  const error = errorOf(validated.fields[options.field]);
  return [
    Input(h, {
      id: options.id,
      label: options.label,
      value: model.form.values[options.field],
      invalid: error !== null,
      hasExternalDescription: error !== null,
      onUpdate: (value) => AppMessage.UpdatedField({ field: options.field, value }),
    }).attr("placeholder", options.placeholder),
    error !== null &&
      h.p
        .attr("id", fieldDescriptionId(options.id))
        .class("text-sm text-destructive")
        .children(error),
  ];
};

const DedupeField = (h: H, model: AppModel) =>
  h.div.class("flex flex-col gap-1.5").children(
    h.label.attr("for", "automation-dedupe").class("text-sm font-medium").children("Deduplicate"),
    h.select
      .id("automation-dedupe")
      .class("h-8 rounded-lg border border-border bg-card px-2 text-sm")
      .value(model.form.values.dedupe)
      .on("change", ({ value }) => AppMessage.UpdatedField({ field: "dedupe", value }))
      .children(
        DedupePolicy.literals.map((policy) =>
          h.option
            .key(policy)
            .attr("value", policy)
            .selected(model.form.values.dedupe === policy)
            .children(policy),
        ),
      ),
  );

const EnvRows = (h: H, model: AppModel) =>
  h.div
    .class("flex flex-col gap-2")
    .attr("role", "group")
    .attr("aria-labelledby", "env-vars-label")
    .children(
      h.div.class("flex items-center justify-between gap-2").children(
        h.p
          .attr("id", "env-vars-label")
          .class("text-sm font-medium")
          .children("Environment variables"),
        Button(h, {
          variant: "outline",
          size: "sm",
          props: { type: "button" },
          onPress: AppMessage.ClickedAddEnvRow(),
        }).children("Add variable"),
      ),
      model.envRows.length === 0
        ? h.p.class("text-sm text-muted-foreground").children("No environment variables.")
        : h.div.class("flex flex-col gap-2").children(
            model.envRows.map((row, index) =>
              h.div
                .key(row.id)
                .class("grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2")
                .children(
                  h.input
                    .class(inputClass)
                    .attrs({ "aria-label": `Variable ${index + 1} key`, placeholder: "KEY" })
                    .value(row.key)
                    .on("input", ({ value }) => AppMessage.UpdatedEnvKey({ id: row.id, value })),
                  h.input
                    .class(inputClass)
                    .attrs({ "aria-label": `Variable ${index + 1} value`, placeholder: "value" })
                    .value(row.value)
                    .on("input", ({ value }) => AppMessage.UpdatedEnvValue({ id: row.id, value })),
                  Button(h, {
                    variant: "ghost",
                    size: "sm",
                    props: { type: "button" },
                    onPress: AppMessage.ClickedRemoveEnvRow({ id: row.id }),
                  }).children("Remove"),
                ),
            ),
          ),
    );

export const AutomationForm = (h: H, model: AppModel) => {
  const formError = model.submitError ?? model.envError;
  const creating = h.isRunning(CreateAutomation);
  return h.form
    .attr("aria-label", "Create automation")
    .class("flex flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-card")
    .on("submit", AppMessage.SubmittedAutomationForm())
    .children(
      h.h2.class("text-lg font-medium").children("Create automation"),
      TextField(h, model, { field: "name", id: "automation-name", label: "Name" }),
      TextField(h, model, {
        field: "repo",
        id: "automation-repo",
        label: "Repository",
        placeholder: "Local path or git URL",
      }),
      TextField(h, model, {
        field: "ref",
        id: "automation-ref",
        label: "Branch or commit",
        placeholder: "Default branch",
      }),
      TextField(h, model, {
        field: "autoDir",
        id: "automation-auto-dir",
        label: "Workflow folder",
        placeholder: ".auto",
      }),
      h.div.class("grid grid-cols-3 gap-3").children(
        h.div.children(
          TextField(h, model, {
            field: "concurrency",
            id: "automation-concurrency",
            label: "Concurrency",
          }),
        ),
        h.div.children(
          TextField(h, model, {
            field: "maxAttempts",
            id: "automation-max-attempts",
            label: "Max attempts",
          }),
        ),
        DedupeField(h, model),
      ),
      EnvRows(h, model),
      formError !== null &&
        h.p.attr("role", "alert").class("text-sm text-destructive").children(formError),
      h.div
        .class("flex items-center gap-3")
        .children(
          Button(h, { props: { type: "submit", disabled: creating } }).children(
            creating ? "Creating…" : "Create automation",
          ),
        ),
    );
};
