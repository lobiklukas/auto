/**
 * Creates an automation, or edits one (every field is sent, as the form shows
 * the whole automation): its workflow and run policy, env, secret bindings
 * and trigger. It emits `Saved` once the API took it.
 */
import { Layer, Option, Schema } from "effect";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import { AutomationId } from "../../../domain/Ids.ts";
import {
  AutomationValidation,
  automationInputOf,
  formOf,
  type FormRows,
} from "./automationForm.ts";
import {
  AutomationFormEvents,
  AutomationFormMessage,
  AutomationFormModel,
  initModel,
} from "./AutomationFormModel.ts";
import { LoadAutomation, LoadSecretChoices, SaveAutomation } from "./commands.ts";
import { EnvRows, RunSettings } from "./formFields.ts";
import { SecretBindings } from "./secretFields.ts";
import { TriggerFields } from "./triggerFields.ts";

const toggled = <A>(values: ReadonlyArray<A>, value: A, selected: boolean): ReadonlyArray<A> =>
  selected
    ? values.includes(value)
      ? values
      : [...values, value]
    : values.filter((existing) => existing !== value);

const nextId = (rows: FormRows, prefix: string) => ({
  id: `${prefix}-${rows.nextRowId}`,
  nextRowId: rows.nextRowId + 1,
});

const FormDef = Html.component({
  name: "AutomationFormPage",
  /** The automation to edit; null creates one. */
  props: Schema.Struct({ automationId: Schema.NullOr(AutomationId) }),
  model: AutomationFormModel,
  message: AutomationFormMessage,
  events: AutomationFormEvents,
});

/** The page as defined, requiring its Commands. Tests resolve them by hand. */
export const AutomationFormPageNoDeps = FormDef.make({
  init: ($) => {
    const id = $.props.automationId;
    const loads = $.set(initModel()).run(LoadSecretChoices.make());
    return id === null ? loads : loads.run(LoadAutomation.make({ id }));
  },
  update: {
    SucceededLoadAutomation: ($, { automation }) => {
      const { form, rows } = formOf(automation);
      return $.evolve({ editing: automation, loadError: null, form: () => form, rows: () => rows });
    },
    FailedLoadAutomation: ($, { reason }) => $.evolve({ loadError: reason }),
    SucceededLoadSecrets: ($, { secrets }) => $.evolve({ secrets, secretsError: null }),
    FailedLoadSecrets: ($, { reason }) => $.evolve({ secretsError: reason }),
    UpdatedField: ($, { field, value }) =>
      $.evolve({
        form: (form) => AutomationValidation.change(form, field, value),
        rowsError: null,
        submitError: null,
      }),
    ToggledEnabled: ($, { enabled }) => $.evolve({ rows: (rows) => ({ ...rows, enabled }) }),
    UpdatedEnvKey: ($, { id, value }) =>
      $.evolve({
        rows: (rows) => ({
          ...rows,
          envRows: rows.envRows.map((row) => (row.id === id ? { ...row, key: value } : row)),
        }),
        rowsError: null,
      }),
    UpdatedEnvValue: ($, { id, value }) =>
      $.evolve({
        rows: (rows) => ({
          ...rows,
          envRows: rows.envRows.map((row) => (row.id === id ? { ...row, value } : row)),
        }),
        rowsError: null,
      }),
    ClickedAddEnvRow: ($) =>
      $.evolve({
        rows: (rows) => {
          const { id, nextRowId } = nextId(rows, "env");
          return { ...rows, nextRowId, envRows: [...rows.envRows, { id, key: "", value: "" }] };
        },
      }),
    ClickedRemoveEnvRow: ($, { id }) =>
      $.evolve({
        rows: (rows) => ({ ...rows, envRows: rows.envRows.filter((row) => row.id !== id) }),
        rowsError: null,
      }),
    ToggledSecret: ($, { secret, selected }) =>
      $.evolve({
        rows: (rows) => ({
          ...rows,
          bindings: selected
            ? rows.bindings.some((row) => row.secret === secret)
              ? rows.bindings
              : [...rows.bindings, { secret, env: "" }]
            : rows.bindings.filter((row) => row.secret !== secret),
        }),
        rowsError: null,
      }),
    UpdatedBindingEnv: ($, { secret, value }) =>
      $.evolve({
        rows: (rows) => ({
          ...rows,
          bindings: rows.bindings.map((row) =>
            row.secret === secret ? { ...row, env: value } : row,
          ),
        }),
        rowsError: null,
      }),
    ToggledOn: ($, { event, selected }) =>
      $.evolve({ rows: (rows) => ({ ...rows, on: toggled(rows.on, event, selected) }) }),
    ToggledLevel: ($, { level, selected }) =>
      $.evolve({ rows: (rows) => ({ ...rows, levels: toggled(rows.levels, level, selected) }) }),
    ToggledUnhandledOnly: ($, { selected }) =>
      $.evolve({ rows: (rows) => ({ ...rows, unhandledOnly: selected }) }),
    UpdatedTagKey: ($, { id, value }) =>
      $.evolve({
        rows: (rows) => ({
          ...rows,
          tagRows: rows.tagRows.map((row) => (row.id === id ? { ...row, key: value } : row)),
        }),
        rowsError: null,
      }),
    UpdatedTagValues: ($, { id, value }) =>
      $.evolve({
        rows: (rows) => ({
          ...rows,
          tagRows: rows.tagRows.map((row) => (row.id === id ? { ...row, values: value } : row)),
        }),
        rowsError: null,
      }),
    ClickedAddTagRow: ($) =>
      $.evolve({
        rows: (rows) => {
          const { id, nextRowId } = nextId(rows, "tag");
          return { ...rows, nextRowId, tagRows: [...rows.tagRows, { id, key: "", values: "" }] };
        },
      }),
    ClickedRemoveTagRow: ($, { id }) =>
      $.evolve({
        rows: (rows) => ({ ...rows, tagRows: rows.tagRows.filter((row) => row.id !== id) }),
        rowsError: null,
      }),
    SubmittedAutomationForm: ($) => {
      const form = AutomationValidation.submit($.model.form);
      const values = AutomationValidation.validate(form).value;
      if (Option.isNone(values)) return $.evolve({ form: () => form, submitError: null });
      const checked = automationInputOf(values.value, $.model.rows);
      if ("error" in checked) {
        return $.evolve({ form: () => form, rowsError: checked.error, submitError: null });
      }
      return $.evolve({ form: () => form, rowsError: null, submitError: null }).run(
        SaveAutomation.make({ id: $.props.automationId, input: checked.value }),
      );
    },
    SucceededSaveAutomation: ($, { automation }) =>
      $.emit(AutomationFormEvents.Saved({ automation })),
    FailedSaveAutomation: ($, { reason }) => $.evolve({ submitError: reason }),
  },
  head: ($) => [Head.title($.props.automationId === null ? "New automation" : "Edit automation")],
  view: (h, model) => {
    const editing = h.props.automationId !== null;
    const title = editing ? "Edit automation" : "Create automation";
    if (editing && model.editing === null) {
      return h.section
        .class("flex flex-col gap-2")
        .children(
          h.h2.class("text-lg font-medium").children(title),
          model.loadError === null
            ? h.p.class("text-sm text-muted-foreground").children("Loading automation…")
            : h.p.attr("role", "alert").class("text-sm text-destructive").children(model.loadError),
        );
    }
    const saving = h.isRunning(SaveAutomation);
    const formError = model.submitError ?? model.rowsError;
    return h.form
      .attr("aria-label", title)
      .attr("novalidate", "")
      .class("flex flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-card")
      .on("submit", AutomationFormMessage.SubmittedAutomationForm())
      .children(
        h.h2.class("text-lg font-medium").children(title),
        RunSettings(h, model),
        EnvRows(h, model),
        SecretBindings(h, model),
        TriggerFields(h, model),
        formError !== null &&
          h.p.attr("role", "alert").class("text-sm text-destructive").children(formError),
        h.div
          .class("flex items-center gap-3")
          .children(
            Button(h, { props: { type: "submit", disabled: saving } }).children(
              saving ? "Saving…" : editing ? "Save automation" : "Create automation",
            ),
          ),
      );
  },
});

/** The page with its Commands provided; they need `AutoClient`. */
export const AutomationFormPage = AutomationFormPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(LoadAutomation.layer, LoadSecretChoices.layer, SaveAutomation.layer),
  ),
);
