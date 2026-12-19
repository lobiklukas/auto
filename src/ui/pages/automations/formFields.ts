/**
 * The automation form's controls: text and select fields bound to the
 * `Validation`, checkboxes, an editable key-value list (env variables, tag
 * filters) with each row's problem on its input, the section panels, and the
 * run settings and env sections.
 */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { panelClass } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import {
  checkboxClass,
  fieldLabelClass,
  fieldWrapperClass,
  Input,
  inputClass,
  requiredLabelClass,
  selectClass,
} from "@/components/ui/input";
import { describedBy, Description, errorOf } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { DedupePolicy } from "../../../domain/Automation.ts";
import {
  type FormField,
  type KeyValueList,
  type KeyValueRow,
  rowInputId,
} from "./automationFormState.ts";
import { AutomationFormMessage, type FormView } from "./AutomationFormModel.ts";

export type H = Html.H<AutomationFormMessage>;

export const TextField = (
  h: H,
  view: FormView,
  options: {
    readonly field: FormField;
    readonly id: string;
    readonly label: string;
    readonly placeholder?: string;
    readonly hint?: string;
    readonly required?: boolean;
    /** A machine value (a path, a URL, a slug): set in mono. */
    readonly mono?: boolean;
    /** A number: tabular figures. */
    readonly numeric?: boolean;
  },
) => {
  const error = errorOf(view.fields[options.field]);
  return h.div.class("flex min-w-0 flex-col gap-2").children(
    Input(h, {
      id: options.id,
      label: options.label,
      required: options.required === true,
      value: view.model.form.values[options.field],
      invalid: error !== null,
      hasExternalDescription: error !== null || options.hint !== undefined,
      onUpdate: (value) => AutomationFormMessage.UpdatedField({ field: options.field, value }),
    })
      .attr("placeholder", options.placeholder)
      .class(
        cn(
          options.mono === true &&
            "font-mono text-[13px] placeholder:font-sans placeholder:text-sm",
          options.numeric === true && "tabular-nums",
        ),
      ),
    Description(h, options.id, error, options.hint),
  );
};

export type Choice = { readonly value: string; readonly label: string };

export const SelectField = (
  h: H,
  view: FormView,
  options: {
    readonly field: FormField;
    readonly id: string;
    readonly label: string;
    readonly choices: ReadonlyArray<Choice>;
    readonly hint?: string;
    readonly required?: boolean;
    readonly className?: string;
  },
) => {
  const error = errorOf(view.fields[options.field]);
  const value = view.model.form.values[options.field];
  return h.div.class(fieldWrapperClass, "min-w-0", options.className).children(
    h.label
      .attr("for", options.id)
      .class(fieldLabelClass, options.required === true && requiredLabelClass)
      .children(options.label),
    h.select
      .id(options.id)
      .class(selectClass, "w-full")
      .attrs({
        ...describedBy(options.id, error, options.hint),
        "aria-required": options.required === true ? "true" : undefined,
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
  h.div.class("flex items-center gap-2.5").children(
    h.input
      .id(options.id)
      .attr("type", "checkbox")
      .class(checkboxClass)
      .checked(options.checked)
      .on("change", ({ checked }) => options.onChange(checked)),
    h.label.attr("for", options.id).class("cursor-pointer text-sm").children(options.label),
  );

/**
 * One panel of the form: a fieldset whose legend is the panel's title, a line
 * on what it controls (the fieldset's description), then its fields. The
 * legend floats so it lays out inside the panel instead of on its border.
 */
export const Section = (
  h: H,
  options: { readonly id: string; readonly title: string; readonly description: string },
  ...content: View.Children<AutomationFormMessage, never>
) =>
  h.fieldset
    .class(panelClass, "min-w-0")
    .attr("aria-describedby", `${options.id}-description`)
    .children(
      h.legend
        .class("float-left w-full px-5 pt-5 text-sm font-semibold text-foreground sm:px-6")
        .children(options.title),
      h.p
        .id(`${options.id}-description`)
        .class("clear-both px-5 pt-1 text-[13px] text-pretty text-muted-foreground sm:px-6")
        .children(options.description),
      h.div.class("flex flex-col gap-5 px-5 pt-5 pb-6 sm:px-6").children(...content),
    );

/** A titled group inside a section, ruled off from what is above it. */
export const Group = (
  h: H,
  legend: string,
  ...content: View.Children<AutomationFormMessage, never>
) =>
  h.fieldset
    .class("-mx-5 min-w-0 border-t border-border px-5 pt-5 sm:-mx-6 sm:px-6")
    .children(
      h.legend
        .class("float-left w-full text-[13px] font-semibold text-foreground")
        .children(legend),
      h.div.class("clear-both pt-4").children(...content),
    );

/** A quiet label over a cluster of controls that has no single control to label. */
export const ClusterLabel = (h: H, id: string, text: string) =>
  h.p.id(id).class("text-[13px] font-medium text-foreground").children(text);

/** A key-value row's inputs: mono, a hair tighter than the page's fields. */
const rowInputClass = cn(inputClass, "h-8 font-mono text-[13px]");

/**
 * One editable key-value list: a two-column grid (key | value) with each
 * row's problem under its key and an icon-only Remove; then Add.
 */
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
  const grid = "grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_2rem] items-start gap-2";
  return h.div.class("flex flex-col gap-3").children(
    rows.length > 0 &&
      h.div.class("flex flex-col gap-2").children(
        // The inputs carry their own names; the column heads are for the eye.
        h.div
          .attr("aria-hidden", "true")
          .class(grid, "text-xs text-muted-foreground capitalize")
          .children(h.span.children(options.columns.key), h.span.children(options.columns.value)),
        rows.map((row, index) => {
          const keyId = rowInputId(row.id, "key");
          const keyError = view.rowErrors.get(keyId) ?? null;
          const label = `${options.noun} ${index + 1}`;
          const remove = `Remove ${label.toLowerCase()}`;
          return h.div
            .key(row.id)
            .class(grid)
            .children(
              h.div.class("flex min-w-0 flex-col gap-1").children(
                h.input
                  .id(keyId)
                  .class(rowInputClass)
                  .attrs({
                    "aria-label": `${label} ${options.columns.key}`,
                    placeholder: options.placeholders.key,
                    spellcheck: "false",
                    autocomplete: "off",
                    ...describedBy(keyId, keyError),
                  })
                  .value(row.key)
                  .on("input", ({ value }) =>
                    AutomationFormMessage.UpdatedRow({ list, id: row.id, column: "key", value }),
                  ),
                Description(h, keyId, keyError, undefined),
              ),
              h.input
                .class(rowInputClass)
                .attrs({
                  "aria-label": `${label} ${options.columns.value}`,
                  placeholder: options.placeholders.value,
                  spellcheck: "false",
                  autocomplete: "off",
                })
                .value(row.value)
                .on("input", ({ value }) =>
                  AutomationFormMessage.UpdatedRow({ list, id: row.id, column: "value", value }),
                ),
              Button(h, {
                variant: "ghost",
                size: "icon-sm",
                props: { type: "button" },
                onPress: AutomationFormMessage.ClickedRemoveRow({ list, id: row.id }),
              })
                .attrs({ "aria-label": remove, title: remove })
                .children(Icon(h, "x")),
            );
        }),
      ),
    h.div.children(
      Button(h, {
        variant: "outline",
        size: "sm",
        props: { type: "button" },
        onPress: AutomationFormMessage.ClickedAddRow({ list }),
      }).children(Icon(h, "plus"), options.add),
    ),
  );
};

export const RunSettings = (h: H, view: FormView) =>
  Section(
    h,
    {
      id: "automation-workflow",
      title: "Workflow",
      description:
        "The repository and folder the workflow runs from, and how its runs queue, retry and deduplicate.",
    },
    h.div.class("grid gap-5 sm:grid-cols-2").children(
      TextField(h, view, { field: "name", id: "automation-name", label: "Name", required: true }),
      TextField(h, view, {
        field: "repo",
        id: "automation-repo",
        label: "Repository",
        placeholder: "Local path or git URL",
        required: true,
        mono: true,
      }),
      TextField(h, view, {
        field: "ref",
        id: "automation-ref",
        label: "Branch or commit",
        placeholder: "Default branch",
        mono: true,
      }),
      TextField(h, view, {
        field: "autoDir",
        id: "automation-auto-dir",
        label: "Workflow folder",
        placeholder: ".auto",
        mono: true,
      }),
    ),
    h.div.class("grid grid-cols-2 gap-5 sm:grid-cols-3").children(
      TextField(h, view, {
        field: "concurrency",
        id: "automation-concurrency",
        label: "Concurrency",
        numeric: true,
      }),
      TextField(h, view, {
        field: "maxAttempts",
        id: "automation-max-attempts",
        label: "Max attempts",
        numeric: true,
      }),
      SelectField(h, view, {
        className: "max-sm:col-span-2",
        field: "dedupe",
        id: "automation-dedupe",
        label: "Deduplicate",
        choices: DedupePolicy.literals.map((policy) => ({ value: policy, label: policy })),
      }),
    ),
    Checkbox(h, {
      id: "automation-enabled",
      label: "Enabled (a disabled automation records its deliveries as ignored)",
      checked: view.model.rows.enabled,
      onChange: (enabled) => AutomationFormMessage.ToggledEnabled({ enabled }),
    }),
  );

export const EnvRows = (h: H, view: FormView) =>
  Section(
    h,
    {
      id: "automation-env",
      title: "Environment variables",
      description: "Plain values set in every run's environment. Put tokens and keys in Secrets.",
    },
    view.model.rows.env.length === 0 &&
      h.p.class("text-[13px] text-muted-foreground").children("No environment variables."),
    KeyValueRows(h, view, {
      list: "env",
      noun: "Variable",
      columns: { key: "key", value: "value" },
      placeholders: { key: "KEY", value: "value" },
      add: "Add variable",
    }),
  );
