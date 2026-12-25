/**
 * The automation form's controls: text and select fields bound to the
 * `Validation`, a segmented choice, checkboxes, an editable key-value list (env
 * variables, tag filters) with each row's problem on its input, the labelled
 * sections, and the workflow and run sections.
 */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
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
import { RadioGroupPrimitive, RadioGroupRoot } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { describedBy, errorOf, fieldDescriptionId } from "@/lib/fields";
import { Icon, type IconData } from "@/lib/icon";
import { PlusIcon, XIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { DedupePolicy } from "../../../domain/Automation.ts";
import {
  type FormField,
  type FormRows,
  type KeyValueList,
  type KeyValueRow,
  rowInputId,
} from "./automationFormState.ts";
import { AutomationFormMessage, type FormPart, type FormView } from "./AutomationFormModel.ts";

export type H = Html.H<AutomationFormMessage>;

/** A required field's label: the asterisk is drawn, so the label's text stays the field's name. */
const requiredLabelClass = "after:-ml-1 after:text-muted-foreground after:content-['*']";

/** Machine values (paths, URLs, slugs, env names): mono, with a sans placeholder. */
const monoInputClass = "font-mono text-sm md:text-sm placeholder:font-sans";

/**
 * Under a control: its error while it has one, else its hint. Either way its
 * id is the control's description id, so `describedBy` points at it.
 */
export const FieldHint = (h: H, id: string, error: string | null, hint: string | undefined) =>
  error !== null
    ? FieldError(h, { class: "text-sm" }).attr("id", fieldDescriptionId(id)).children(error)
    : hint !== undefined &&
      FieldDescription(h, { class: "text-sm text-pretty" })
        .attr("id", fieldDescriptionId(id))
        .children(hint);

export const TextField = (
  h: H,
  view: FormView,
  options: {
    readonly field: FormField;
    readonly id: string;
    readonly label: string;
    readonly placeholder?: string | undefined;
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
    /** Answers a choice instead of storing it in the field. */
    readonly onChoose?: (value: string) => AutomationFormMessage;
  },
) => {
  const error = errorOf(view.fields[options.field]);
  const value = view.model.form.values[options.field];
  const required = options.required === true;
  return Field(h, { class: "min-w-0" })
    .attr("data-invalid", error === null ? undefined : "true")
    .children(
      FieldLabel(h, { class: cn(required && requiredLabelClass) })
        .attr("for", options.id)
        .children(options.label),
      NativeSelect(h, {
        value,
        onChange: ({ value }) =>
          options.onChoose?.(value) ??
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

export type Segment = {
  readonly value: string;
  readonly label: string;
  readonly icon?: IconData;
};

/** One choice out of a few, as joined buttons: radios, so the arrow keys move between them. */
export const Segmented = (
  h: H,
  options: {
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly segments: ReadonlyArray<Segment>;
    readonly onPick: (value: string) => AutomationFormMessage | undefined;
  },
) =>
  RadioGroupPrimitive(h, {
    key: options.key,
    props: { value: options.value, items: options.segments.map(({ value }) => ({ value })) },
    onEmit: { Picked: ({ value }) => options.onPick(value) },
    view: (radioGroup) =>
      RadioGroupRoot(h, radioGroup, {
        class:
          "flex w-fit max-w-full gap-0 overflow-x-auto rounded-md border border-input bg-background",
      })
        .attr("aria-label", options.label)
        .children(
          options.segments.map(({ value, label, icon }) =>
            radioGroup
              .radio({
                element: h.button.class(
                  "inline-flex h-8 shrink-0 items-center gap-2 border-r border-border px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none last:border-r-0 not-data-checked:hover:bg-hover not-data-checked:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-checked:bg-primary data-checked:text-primary-foreground",
                ),
                value,
              })
              .key(value)
              .children(icon !== undefined && Icon(h, icon, { class: "size-4" }), label),
          ),
        ),
  });

/**
 * One section of the form: its title and what it is for beside its fields, or
 * above them where the form is narrow. A rule parts it from the one before.
 */
export const Section = <A extends View.Children<AutomationFormMessage>>(
  h: H,
  options: { readonly id: string; readonly title: string; readonly description: string },
  ...content: A
) =>
  h.div
    .attrs({
      id: options.id,
      role: "group",
      "aria-labelledby": `${options.id}-title`,
      "aria-describedby": `${options.id}-description`,
    })
    .class(
      "grid min-w-0 gap-x-8 gap-y-4 border-t border-border py-6 first:border-t-0 first:pt-0 @2xl:grid-cols-[10.5rem_minmax(0,1fr)]",
    )
    .children(
      h.div
        .class("flex flex-col gap-1")
        .children(
          h.h2
            .id(`${options.id}-title`)
            .class("text-sm font-semibold text-foreground")
            .children(options.title),
          h.p
            .id(`${options.id}-description`)
            .class("text-xs text-pretty text-muted-foreground")
            .children(options.description),
        ),
      h.div.class("flex min-w-0 flex-col gap-5").children(...content),
    );

/** Fields one under the other. */
export const stackClass = "flex min-w-0 flex-col gap-5";

/** Two fields side by side, from a phone's width up. */
export const pairClass = "grid gap-5 sm:grid-cols-2";

/** A labelled cluster of controls that has no single control to label. */
export const Cluster = <A extends View.Children<AutomationFormMessage>>(
  h: H,
  legend: string,
  ...content: A
) =>
  FieldSet(h, { class: "min-w-0 gap-2.5" }).children(
    FieldLegend(h, { variant: "label", class: "mb-2.5 text-sm" }).children(legend),
    ...content,
  );

/** A key-value row's inputs: mono, the hair-tight row height. */
const rowInputClass = "h-8 font-mono text-sm md:text-sm";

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

/** Where the workflow is, and the automation's name, which a new one takes from its repository. */
export const WorkflowFields = (h: H, view: FormView) =>
  Section(
    h,
    {
      id: "automation-workflow",
      title: "Workflow",
      description: "The program in your repository's workflow folder.",
    },
    TextField(h, view, {
      field: "repo",
      id: "automation-repo",
      label: "Repository",
      placeholder: "Git URL, or a path on the worker",
      required: true,
      mono: true,
    }),
    h.div.class(pairClass).children(
      TextField(h, view, {
        field: "autoDir",
        id: "automation-auto-dir",
        label: "Workflow folder",
        placeholder: ".auto",
        mono: true,
      }),
      TextField(h, view, {
        field: "ref",
        id: "automation-ref",
        label: "Branch or commit",
        placeholder: "Default branch",
        mono: true,
      }),
    ),
    TextField(h, view, {
      field: "name",
      id: "automation-name",
      label: "Name",
      placeholder: view.automation === null ? "Taken from the repository" : undefined,
      required: true,
    }),
  );

const DEDUPE_CHOICES: ReadonlyArray<{ readonly value: DedupePolicy; readonly label: string }> = [
  { value: "active", label: "Skip while one is queued or running" },
  { value: "active-or-succeeded", label: "Skip once one has succeeded, too" },
  { value: "none", label: "Never skip" },
];

/** What the folded run settings say: every one of them, in words. */
export const runsSummary = ({ values }: FormView["model"]["form"], rows: FormRows): string => {
  const limit =
    values.concurrency.trim() === "1"
      ? "One run at a time"
      : `Up to ${values.concurrency.trim()} runs at a time`;
  const attempts =
    values.maxAttempts.trim() === "1" ? "1 attempt" : `up to ${values.maxAttempts.trim()} attempts`;
  const dedupe =
    values.dedupe === "none"
      ? "duplicates are never skipped"
      : values.dedupe === "active"
        ? "a duplicate of an active run is skipped"
        : "a duplicate of an active or succeeded run is skipped";
  const notify =
    values.notifySecret === ""
      ? "No notifications."
      : `${values.notifySecret} is notified when a run is ${rows.notifyOn.join(" or ")}.`;
  return `${rows.enabled ? "" : "Disabled. "}${limit}, ${attempts}; ${dedupe}. ${notify}`;
};

/** How runs queue, retry and deduplicate, whether they start at all, and who hears of a failure. */
export const RunFields = <A extends View.Children<AutomationFormMessage>>(
  h: H,
  view: FormView,
  ...notifications: A
) =>
  Section(
    h,
    { id: "automation-runs", title: "Runs", description: "Limits, retries and notifications." },
    view.model.shown.includes("runs")
      ? h.div.class(stackClass).children(
          h.div
            .key("limits")
            .class(pairClass)
            .children(
              TextField(h, view, {
                field: "concurrency",
                id: "automation-concurrency",
                label: "Concurrency",
                hint: "Runs at the same time; the others wait.",
                numeric: true,
              }),
              TextField(h, view, {
                field: "maxAttempts",
                id: "automation-max-attempts",
                label: "Max attempts",
                hint: "Used when a worker is lost during a run.",
                numeric: true,
              }),
            ),
          SelectField(h, view, {
            field: "dedupe",
            id: "automation-dedupe",
            label: "Deduplicate",
            choices: DEDUPE_CHOICES,
            hint: "For runs with the same dedupe key.",
          }).key("dedupe"),
          h.div
            .key("notifications")
            .class("flex flex-col gap-4")
            .children(...notifications),
          Field(h, { orientation: "horizontal", class: "items-start gap-3" })
            .key("enabled")
            .children(
              Switch(h, {
                props: { checked: view.model.rows.enabled },
                onToggle: ({ checked }) =>
                  AutomationFormMessage.ToggledEnabled({ enabled: checked }),
                class: "mt-0.5",
              }).attrs({
                id: "automation-enabled",
                "aria-describedby": fieldDescriptionId("automation-enabled"),
              }),
              FieldContent(h).children(
                FieldLabel(h, { class: "cursor-pointer" })
                  .attr("for", "automation-enabled")
                  .children("Enabled"),
                FieldDescription(h, { class: "text-sm" })
                  .attr("id", fieldDescriptionId("automation-enabled"))
                  .children("A disabled automation records its deliveries as ignored."),
              ),
            ),
        )
      : Folded(h, {
          summary: runsSummary(view.model.form, view.model.rows),
          part: "runs",
          action: "Change",
          label: "Change the run settings",
        }),
  );

/** A folded part: what it is set to, and the button that unfolds it. */
export const Folded = (
  h: H,
  options: {
    readonly summary: string;
    readonly part: FormPart;
    readonly action: string;
    /** The button's accessible name, which starts with its text. */
    readonly label: string;
  },
) =>
  h.div.class("flex flex-wrap items-center justify-between gap-x-6 gap-y-3").children(
    h.p
      .class("max-w-prose min-w-0 flex-1 basis-64 text-sm text-pretty text-muted-foreground")
      .children(options.summary),
    Button(h, {
      variant: "outline",
      size: "sm",
      props: { type: "button" },
      onPress: AutomationFormMessage.ClickedShowPart({ part: options.part }),
    })
      .attr("aria-label", options.label)
      .children(options.action),
  );
