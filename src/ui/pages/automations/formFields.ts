/**
 * The automation form's controls: text and select fields bound to the
 * `Validation`, checkboxes, an editable key-value list (env variables, tag
 * filters) with each row's problem on its input, and the run settings and env
 * sections.
 */
import type { Validation, View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import { fieldDescriptionId, Input, inputClass } from "@/components/ui/input";
import { DedupePolicy } from "../../../domain/Automation.ts";
import {
  AutomationValidation,
  type FormField,
  type KeyValueList,
  type KeyValueRow,
  rowInputId,
} from "./automationFormState.ts";
import {
  AutomationFormMessage,
  type AutomationFormModel,
  type FormView,
} from "./AutomationFormModel.ts";

export type H = Html.H<AutomationFormMessage>;

export const selectClass = "h-8 rounded-lg border border-border bg-card px-2 text-sm";

const errorOf = (field: Validation.Field<string>): string | null =>
  field._tag === "Invalid" ? (field.errors[0] ?? null) : null;

const fieldError = (model: AutomationFormModel, field: FormField): string | null =>
  errorOf(AutomationValidation.validate(model.form).fields[field]);

/** The error, else the hint, under a control; its id is the control's description id. */
export const Description = (h: H, id: string, error: string | null, hint: string | undefined) =>
  error !== null
    ? h.p.attr("id", fieldDescriptionId(id)).class("text-sm text-destructive").children(error)
    : hint !== undefined &&
      h.p.attr("id", fieldDescriptionId(id)).class("text-xs text-muted-foreground").children(hint);

/** `aria-invalid` and `aria-describedby` for a control with this error or hint. */
export const describedBy = (
  id: string,
  error: string | null,
  hint?: string,
): {
  readonly "aria-invalid": "true" | undefined;
  readonly "aria-describedby": string | undefined;
} => ({
  "aria-invalid": error === null ? undefined : "true",
  "aria-describedby": error === null && hint === undefined ? undefined : fieldDescriptionId(id),
});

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

export type Choice = { readonly value: string; readonly label: string };

export const SelectField = (
  h: H,
  model: AutomationFormModel,
  options: {
    readonly field: FormField;
    readonly id: string;
    readonly label: string;
    readonly choices: ReadonlyArray<Choice>;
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
      .attrs(describedBy(options.id, error, options.hint))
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

/** One editable key-value list: each row's two inputs, its problem, and Remove; then Add. */
export const KeyValueRows = (
  h: H,
  view: FormView,
  options: {
    readonly list: KeyValueList;
    /** e.g. "Variable" for "Variable 1 key". */
    readonly noun: string;
    readonly columns: { readonly key: string; readonly value: string };
    readonly placeholders: { readonly key: string; readonly value: string };
    readonly add: string;
  },
) => {
  const rows: ReadonlyArray<KeyValueRow> = view.model.rows[options.list];
  const { list } = options;
  return h.div.class("flex flex-col gap-2").children(
    rows.map((row, index) => {
      const keyId = rowInputId(row.id, "key");
      const keyError = view.rowErrors.get(keyId) ?? null;
      const label = `${options.noun} ${index + 1}`;
      return h.div
        .key(row.id)
        .class("grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2")
        .children(
          h.div.class("flex flex-col gap-1").children(
            h.input
              .id(keyId)
              .class(inputClass)
              .attrs({
                "aria-label": `${label} ${options.columns.key}`,
                placeholder: options.placeholders.key,
                ...describedBy(keyId, keyError),
              })
              .value(row.key)
              .on("input", ({ value }) =>
                AutomationFormMessage.UpdatedRow({ list, id: row.id, column: "key", value }),
              ),
            Description(h, keyId, keyError, undefined),
          ),
          h.input
            .class(inputClass)
            .attrs({
              "aria-label": `${label} ${options.columns.value}`,
              placeholder: options.placeholders.value,
            })
            .value(row.value)
            .on("input", ({ value }) =>
              AutomationFormMessage.UpdatedRow({ list, id: row.id, column: "value", value }),
            ),
          Button(h, {
            variant: "ghost",
            size: "sm",
            props: { type: "button" },
            onPress: AutomationFormMessage.ClickedRemoveRow({ list, id: row.id }),
          })
            .attr("aria-label", `Remove ${label.toLowerCase()}`)
            .children("Remove"),
        );
    }),
    h.div.children(
      Button(h, {
        variant: "outline",
        size: "sm",
        props: { type: "button" },
        onPress: AutomationFormMessage.ClickedAddRow({ list }),
      }).children(options.add),
    ),
  );
};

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

export const EnvRows = (h: H, view: FormView) =>
  Group(
    h,
    "Environment variables",
    view.model.rows.env.length === 0 &&
      h.p.class("text-sm text-muted-foreground").children("No environment variables."),
    KeyValueRows(h, view, {
      list: "env",
      noun: "Variable",
      columns: { key: "key", value: "value" },
      placeholders: { key: "KEY", value: "value" },
      add: "Add variable",
    }),
  );
