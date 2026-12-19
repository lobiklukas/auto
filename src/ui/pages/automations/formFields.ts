/**
 * The automation form's controls: text and select fields bound to the
 * `Validation`, checkboxes, an editable key-value list (env variables, tag
 * filters) with each row's problem on its input, the section cards, and the
 * run settings and env sections.
 */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { describedBy, errorOf, fieldDescriptionId } from "@/lib/fields";
import { Icon } from "@/lib/icon";
import { PlusIcon, XIcon } from "@/lib/icons";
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

/** A required field's label: the asterisk is drawn, so the label's text stays the field's name. */
const requiredLabelClass = "after:-ml-1 after:text-muted-foreground after:content-['*']";

/** Machine values (paths, URLs, slugs, env names): mono, with a sans placeholder. */
const monoInputClass = "font-mono text-[13px] md:text-[13px] placeholder:font-sans";

/**
 * Under a control: its error while it has one, else its hint. Either way its
 * id is the control's description id, so `describedBy` points at it.
 */
export const FieldHint = (h: H, id: string, error: string | null, hint: string | undefined) =>
  error !== null
    ? FieldError(h, { class: "text-[13px]" }).attr("id", fieldDescriptionId(id)).children(error)
    : hint !== undefined &&
      FieldDescription(h, { class: "text-[13px] text-pretty" })
        .attr("id", fieldDescriptionId(id))
        .children(hint);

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
  const required = options.required === true;
  return Field(h, { class: "min-w-0" })
    .attr("data-invalid", error === null ? undefined : "true")
    .children(
      FieldLabel(h, { class: cn(required && requiredLabelClass) })
        .attr("for", options.id)
        .children(options.label),
      Input(h, {
        props: { value: view.model.form.values[options.field] },
        onUpdate: ({ value }) =>
          AutomationFormMessage.UpdatedField({ field: options.field, value }),
        class: cn(
          options.mono === true && monoInputClass,
          options.numeric === true && "tabular-nums",
        ),
      }).attrs({
        id: options.id,
        placeholder: options.placeholder,
        spellcheck: options.mono === true ? "false" : undefined,
        autocomplete: "off",
        "aria-required": required ? "true" : undefined,
        ...describedBy(options.id, error, options.hint),
      }),
      FieldHint(h, options.id, error, options.hint),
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
  const required = options.required === true;
  return Field(h, { class: cn("min-w-0", options.className) })
    .attr("data-invalid", error === null ? undefined : "true")
    .children(
      FieldLabel(h, { class: cn(required && requiredLabelClass) })
        .attr("for", options.id)
        .children(options.label),
      NativeSelect(h, {
        value,
        onChange: ({ value }) =>
          AutomationFormMessage.UpdatedField({ field: options.field, value }),
      })
        .attrs({
          id: options.id,
          "aria-required": required ? "true" : undefined,
          ...describedBy(options.id, error, options.hint),
        })
        .children(
          options.choices.map((choice) =>
            NativeSelectOption(h)
              .key(choice.value)
              .attr("value", choice.value)
              .selected(choice.value === value)
              .children(choice.label),
          ),
        ),
      FieldHint(h, options.id, error, options.hint),
    );
};

/** A checkbox and its label in a row; the label names it, and clicking it toggles it. */
export const CheckboxField = (
  h: H,
  options: {
    readonly id: string;
    readonly label: string;
    readonly checked: boolean;
    readonly onChange: (checked: boolean) => AutomationFormMessage;
  },
) =>
  Field(h, { orientation: "horizontal", class: "w-auto gap-2.5" }).children(
    Checkbox(h, {
      key: options.id,
      props: { checked: options.checked, id: options.id },
      onEmit: { Toggled: ({ checked }) => options.onChange(checked) },
    }),
    FieldLabel(h, { class: "cursor-pointer font-normal" })
      .attr("for", options.id)
      .children(options.label),
  );

/**
 * One section of the form: a card named by its title (a group, described by
 * the line under the title), then its fields.
 */
export const Section = <A extends View.Children<AutomationFormMessage>>(
  h: H,
  options: { readonly id: string; readonly title: string; readonly description: string },
  ...content: A
) =>
  Card(h, { class: "min-w-0 gap-0 py-0" })
    .attrs({
      role: "group",
      "aria-labelledby": `${options.id}-title`,
      "aria-describedby": `${options.id}-description`,
    })
    .children(
      CardHeader(h, { class: "gap-1 border-b border-border px-5 py-4 sm:px-6" }).children(
        CardTitle(h).children(
          h.h2
            .id(`${options.id}-title`)
            .class("text-sm font-semibold text-foreground")
            .children(options.title),
        ),
        CardDescription(h, { class: "text-[13px] text-pretty" })
          .attr("id", `${options.id}-description`)
          .children(options.description),
      ),
      CardContent(h, { class: "flex flex-col gap-5 px-5 py-5 sm:px-6" }).children(...content),
    );

/**
 * A titled group inside a section, ruled off from what is above it. A legend
 * is not a flex item of its fieldset, so its margin, not the gap, spaces it.
 */
export const Group = <A extends View.Children<AutomationFormMessage>>(
  h: H,
  legend: string,
  ...content: A
) =>
  h.div
    .class("-mx-5 border-t border-border px-5 pt-5 sm:-mx-6 sm:px-6")
    .children(
      FieldSet(h, { class: "min-w-0 gap-4" }).children(
        FieldLegend(h, { variant: "label", class: "mb-4 font-semibold" }).children(legend),
        ...content,
      ),
    );

/** A labelled cluster of controls that has no single control to label. */
export const Cluster = <A extends View.Children<AutomationFormMessage>>(
  h: H,
  legend: string,
  ...content: A
) =>
  FieldSet(h, { class: "min-w-0 gap-2.5" }).children(
    FieldLegend(h, { variant: "label", class: "mb-2.5 text-[13px]" }).children(legend),
    ...content,
  );

/** A key-value row's inputs: mono, the hair-tight row height. */
const rowInputClass = "h-8 font-mono text-[13px] md:text-[13px]";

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
          .class(grid, "font-mono text-xs text-muted-foreground uppercase")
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
                Input(h, {
                  props: { value: row.key },
                  onUpdate: ({ value }) =>
                    AutomationFormMessage.UpdatedRow({ list, id: row.id, column: "key", value }),
                  class: rowInputClass,
                }).attrs({
                  id: keyId,
                  "aria-label": `${label} ${options.columns.key}`,
                  placeholder: options.placeholders.key,
                  spellcheck: "false",
                  autocomplete: "off",
                  ...describedBy(keyId, keyError),
                }),
                FieldHint(h, keyId, keyError, undefined),
              ),
              Input(h, {
                props: { value: row.value },
                onUpdate: ({ value }) =>
                  AutomationFormMessage.UpdatedRow({ list, id: row.id, column: "value", value }),
                class: rowInputClass,
              }).attrs({
                "aria-label": `${label} ${options.columns.value}`,
                placeholder: options.placeholders.value,
                spellcheck: "false",
                autocomplete: "off",
              }),
              Button(h, {
                variant: "ghost",
                size: "icon-sm",
                class: "size-8 text-muted-foreground",
                props: { type: "button" },
                onPress: AutomationFormMessage.ClickedRemoveRow({ list, id: row.id }),
              })
                .attrs({ "aria-label": remove, title: remove })
                .children(Icon(h, XIcon, { class: "size-3.5" })),
            );
        }),
      ),
    h.div.children(
      Button(h, {
        variant: "outline",
        size: "sm",
        props: { type: "button" },
        onPress: AutomationFormMessage.ClickedAddRow({ list }),
      }).children(Icon(h, PlusIcon, { class: "size-3.5" }), options.add),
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
    Field(h, { orientation: "horizontal", class: "items-start gap-3" }).children(
      Switch(h, {
        props: { checked: view.model.rows.enabled },
        onToggle: ({ checked }) => AutomationFormMessage.ToggledEnabled({ enabled: checked }),
        class: "mt-0.5",
      }).attrs({
        id: "automation-enabled",
        "aria-describedby": fieldDescriptionId("automation-enabled"),
      }),
      FieldContent(h).children(
        FieldLabel(h, { class: "cursor-pointer" })
          .attr("for", "automation-enabled")
          .children("Enabled"),
        FieldDescription(h, { class: "text-[13px]" })
          .attr("id", fieldDescriptionId("automation-enabled"))
          .children("A disabled automation records its deliveries as ignored."),
      ),
    ),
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
