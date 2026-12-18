/**
 * The automation form's controls: text and select fields bound to the
 * `Validation`, checkboxes, and the run settings and env sections.
 */
import type { Validation, View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import { fieldDescriptionId, Input, inputClass } from "@/components/ui/input";
import { DedupePolicy } from "../../../domain/Automation.ts";
import { AutomationValidation, type FormField } from "./automationForm.ts";
import { AutomationFormMessage, type AutomationFormModel } from "./AutomationFormModel.ts";

export type H = Html.H<AutomationFormMessage>;

export const selectClass = "h-8 rounded-lg border border-border bg-card px-2 text-sm";

const errorOf = (field: Validation.Field<string>): string | null =>
  field._tag === "Invalid" ? (field.errors[0] ?? null) : null;

export const fieldError = (model: AutomationFormModel, field: FormField): string | null =>
  errorOf(AutomationValidation.validate(model.form).fields[field]);

/** The error, else the hint, under a control; its id is the control's description id. */
const Description = (h: H, id: string, error: string | null, hint: string | undefined) =>
  error !== null
    ? h.p.attr("id", fieldDescriptionId(id)).class("text-sm text-destructive").children(error)
    : hint !== undefined &&
      h.p.attr("id", fieldDescriptionId(id)).class("text-xs text-muted-foreground").children(hint);

export const TextField = (
  h: H,
  model: AutomationFormModel,
  options: {
    readonly field: FormField;
    readonly id: string;
    readonly label: string;
    readonly placeholder?: string;
    readonly hint?: string;
  },
) => {
  const error = fieldError(model, options.field);
  return h.div.class("flex flex-col gap-1.5").children(
    Input(h, {
      id: options.id,
      label: options.label,
      value: model.form.values[options.field],
      invalid: error !== null,
      hasExternalDescription: error !== null || options.hint !== undefined,
      onUpdate: (value) => AutomationFormMessage.UpdatedField({ field: options.field, value }),
    }).attr("placeholder", options.placeholder),
    Description(h, options.id, error, options.hint),
  );
};

export const SelectField = (
  h: H,
  model: AutomationFormModel,
  options: {
    readonly field: FormField;
    readonly id: string;
    readonly label: string;
    readonly choices: ReadonlyArray<{ readonly value: string; readonly label: string }>;
    readonly hint?: string;
  },
) => {
  const error = fieldError(model, options.field);
  const value = model.form.values[options.field];
  return h.div.class("flex flex-col gap-1.5").children(
    h.label.attr("for", options.id).class("text-sm font-medium").children(options.label),
    h.select
      .id(options.id)
      .class(selectClass)
      .attrs({
        "aria-invalid": error === null ? undefined : "true",
        "aria-describedby":
          error === null && options.hint === undefined ? undefined : fieldDescriptionId(options.id),
      })
      .value(value)
      .on("change", ({ value }) =>
        AutomationFormMessage.UpdatedField({ field: options.field, value }),
      )
      .children(
        options.choices.map((choice) =>
          h.option
            .key(choice.value)
            .attr("value", choice.value)
            .selected(choice.value === value)
            .children(choice.label),
        ),
      ),
    Description(h, options.id, error, options.hint),
  );
};

export const Checkbox = (
  h: H,
  options: {
    readonly id: string;
    readonly label: string;
    readonly checked: boolean;
    readonly onChange: (checked: boolean) => AutomationFormMessage;
  },
) =>
  h.div.class("flex items-center gap-2").children(
    h.input
      .id(options.id)
      .attr("type", "checkbox")
      .class("size-4 accent-primary")
      .checked(options.checked)
      .on("change", ({ checked }) => options.onChange(checked)),
    h.label.attr("for", options.id).class("text-sm").children(options.label),
  );

/** A titled group of controls. */
export const Group = (
  h: H,
  legend: string,
  ...content: View.Children<AutomationFormMessage, never>
) =>
  h.fieldset
    .class("flex flex-col gap-3 rounded-lg border border-border p-4")
    .children(h.legend.class("px-1 text-sm font-medium").children(legend), ...content);

export const RunSettings = (h: H, model: AutomationFormModel) =>
  Group(
    h,
    "Workflow",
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
    h.div.class("grid gap-3 sm:grid-cols-3").children(
      TextField(h, model, {
        field: "concurrency",
        id: "automation-concurrency",
        label: "Concurrency",
      }),
      TextField(h, model, {
        field: "maxAttempts",
        id: "automation-max-attempts",
        label: "Max attempts",
      }),
      SelectField(h, model, {
        field: "dedupe",
        id: "automation-dedupe",
        label: "Deduplicate",
        choices: DedupePolicy.literals.map((policy) => ({ value: policy, label: policy })),
      }),
    ),
    Checkbox(h, {
      id: "automation-enabled",
      label: "Enabled (a disabled automation records its deliveries as ignored)",
      checked: model.rows.enabled,
      onChange: (enabled) => AutomationFormMessage.ToggledEnabled({ enabled }),
    }),
  );

export const EnvRows = (h: H, model: AutomationFormModel) =>
  Group(
    h,
    "Environment variables",
    model.rows.envRows.length === 0
      ? h.p.class("text-sm text-muted-foreground").children("No environment variables.")
      : h.div.class("flex flex-col gap-2").children(
          model.rows.envRows.map((row, index) =>
            h.div
              .key(row.id)
              .class("grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2")
              .children(
                h.input
                  .class(inputClass)
                  .attrs({ "aria-label": `Variable ${index + 1} key`, placeholder: "KEY" })
                  .value(row.key)
                  .on("input", ({ value }) =>
                    AutomationFormMessage.UpdatedEnvKey({ id: row.id, value }),
                  ),
                h.input
                  .class(inputClass)
                  .attrs({ "aria-label": `Variable ${index + 1} value`, placeholder: "value" })
                  .value(row.value)
                  .on("input", ({ value }) =>
                    AutomationFormMessage.UpdatedEnvValue({ id: row.id, value }),
                  ),
                Button(h, {
                  variant: "ghost",
                  size: "sm",
                  props: { type: "button" },
                  onPress: AutomationFormMessage.ClickedRemoveEnvRow({ id: row.id }),
                })
                  .attr("aria-label", `Remove variable ${index + 1}`)
                  .children("Remove"),
              ),
          ),
        ),
    h.div.children(
      Button(h, {
        variant: "outline",
        size: "sm",
        props: { type: "button" },
        onPress: AutomationFormMessage.ClickedAddEnvRow(),
      }).children("Add variable"),
    ),
  );
