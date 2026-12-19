/**
 * The automation form: creates an automation, or edits one (every field is
 * sent, as the form shows the whole automation): its workflow and run policy,
 * env, secret bindings and trigger. It emits `Saved`, with the automation the
 * API stored, once the API took it.
 */
import { Effect, Option, Result, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { Button } from "@/components/ui/button";
import { failureMessage } from "@/lib/results";
import { AutoClient } from "../../../client/AutoClient.ts";
import { Automation, AutomationInput } from "../../../domain/Automation.ts";
import { AutomationId } from "../../../domain/Ids.ts";
import { AutomationsTag } from "../../automations/ListAutomations.ts";
import { ListSecrets, SecretsTag } from "../../secrets/ListSecrets.ts";
import {
  AutomationValidation,
  automationInputOf,
  type FormRows,
  formOf,
  type KeyValueList,
  type KeyValueRow,
  rowErrors,
} from "./automationFormState.ts";
import {
  AutomationFormEvents,
  AutomationFormMessage,
  AutomationFormModel,
} from "./AutomationFormModel.ts";
import { EnvRows, RunSettings } from "./formFields.ts";
import { NotifyFields } from "./notifyFields.ts";
import { SecretBindings } from "./secretFields.ts";
import { TriggerFields } from "./triggerFields.ts";

/** Creates the automation (`id` null), or replaces every field of an existing one. */
export class SaveAutomation extends Command.Service<SaveAutomation>()(
  "auto/automationForm/SaveAutomation",
  {
    args: { id: Schema.NullOr(AutomationId), input: AutomationInput },
    success: AutomationFormMessage,
    // A secret's `usedBy` follows the bindings.
    invalidates: () => [AutomationsTag, SecretsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id, input }) =>
        (id === null ? client.createAutomation(input) : client.updateAutomation(id, input)).pipe(
          Effect.match({
            onSuccess: (automation) =>
              AutomationFormMessage.SucceededSaveAutomation({ automation }),
            onFailure: (error) =>
              AutomationFormMessage.FailedSaveAutomation({ reason: error.message }),
          }),
        );
    }),
  );
}

const toggled = <A>(values: ReadonlyArray<A>, value: A, selected: boolean): ReadonlyArray<A> =>
  selected
    ? values.includes(value)
      ? values
      : [...values, value]
    : values.filter((existing) => existing !== value);

const withList = (
  rows: FormRows,
  list: KeyValueList,
  change: (entries: ReadonlyArray<KeyValueRow>) => ReadonlyArray<KeyValueRow>,
): FormRows =>
  list === "env" ? { ...rows, env: change(rows.env) } : { ...rows, tags: change(rows.tags) };

/** The form as defined, requiring its Command and query. Tests resolve them by hand. */
export const AutomationFormNoDeps = Html.component({
  name: "AutomationForm",
  /** The automation to edit; null creates one. */
  props: Schema.Struct({ automation: Schema.NullOr(Automation) }),
  model: AutomationFormModel,
  message: AutomationFormMessage,
  events: AutomationFormEvents,
  queries: { secrets: { query: ListSecrets, args: () => ({}) } },
}).make({
  init: ($) => ({ ...formOf($.props.automation), submitError: null }),
  update: {
    UpdatedField: ($, { field, value }) =>
      $.evolve({
        form: (form) => AutomationValidation.change(form, field, value),
        submitError: null,
      }),
    ToggledEnabled: ($, { enabled }) => $.evolve({ rows: (rows) => ({ ...rows, enabled }) }),
    UpdatedRow: ($, { list, id, column, value }) =>
      $.evolve({
        rows: (rows) =>
          withList(rows, list, (entries) =>
            entries.map((row) => (row.id === id ? { ...row, [column]: value } : row)),
          ),
      }),
    ClickedAddRow: ($, { list }) =>
      $.evolve({
        rows: (rows) => ({
          ...withList(rows, list, (entries) => [
            ...entries,
            { id: `row-${rows.nextRowId}`, key: "", value: "" },
          ]),
          nextRowId: rows.nextRowId + 1,
        }),
      }),
    ClickedRemoveRow: ($, { list, id }) =>
      $.evolve({
        rows: (rows) => withList(rows, list, (entries) => entries.filter((row) => row.id !== id)),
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
      }),
    UpdatedBindingEnv: ($, { secret, value }) =>
      $.evolve({
        rows: (rows) => ({
          ...rows,
          bindings: rows.bindings.map((row) =>
            row.secret === secret ? { ...row, env: value } : row,
          ),
        }),
      }),
    ToggledNotifyOn: ($, { outcome, selected }) =>
      $.evolve({
        rows: (rows) => ({ ...rows, notifyOn: toggled(rows.notifyOn, outcome, selected) }),
      }),
    ToggledOn: ($, { event, selected }) =>
      $.evolve({ rows: (rows) => ({ ...rows, on: toggled(rows.on, event, selected) }) }),
    ToggledListFilter: ($, { filter, set }) =>
      $.evolve({
        rows: (rows) => ({ ...rows, setFilters: toggled(rows.setFilters, filter, set) }),
      }),
    ToggledLevel: ($, { level, selected }) =>
      $.evolve({ rows: (rows) => ({ ...rows, levels: toggled(rows.levels, level, selected) }) }),
    ToggledUnhandledOnly: ($, { selected }) =>
      $.evolve({ rows: (rows) => ({ ...rows, unhandledOnly: selected }) }),
    SubmittedAutomationForm: ($) => {
      const form = AutomationValidation.submit($.model.form);
      const submitted = $.evolve({ form: () => form, submitError: null });
      return Option.match(AutomationValidation.validate(form).value, {
        onNone: () => submitted,
        onSome: (values) =>
          // Each row's problem shows on its input; what the domain refuses shows under the form.
          rowErrors(values, $.model.rows).size > 0
            ? submitted
            : Result.match(automationInputOf(values, $.model.rows), {
                onFailure: (problem) => $.evolve({ form: () => form, submitError: problem }),
                onSuccess: (input) =>
                  submitted.run(SaveAutomation.make({ id: $.props.automation?.id ?? null, input })),
              }),
      });
    },
    SucceededSaveAutomation: ($, { automation }) =>
      $.emit(AutomationFormEvents.Saved({ automation })),
    FailedSaveAutomation: ($, { reason }) => $.evolve({ submitError: reason }),
  },
  view: (h, model) => {
    const editing = h.props.automation !== null;
    const title = editing ? "Edit automation" : "Create automation";
    const view = {
      model,
      fields: AutomationValidation.validate(model.form).fields,
      secrets: AsyncResult.getOrElse(h.queries.secrets, () => []),
      secretsError: failureMessage(h.queries.secrets),
      rowErrors: model.form.submitted
        ? rowErrors(model.form.values, model.rows)
        : new Map<string, string>(),
    };
    const saving = h.isRunning(SaveAutomation);
    return h.form
      .attr("aria-label", title)
      .attr("novalidate", "")
      .class("flex flex-col gap-6")
      .on("submit", AutomationFormMessage.SubmittedAutomationForm())
      .children(
        RunSettings(h, view),
        EnvRows(h, view),
        SecretBindings(h, view),
        TriggerFields(h, view),
        NotifyFields(h, view),
        // The submit bar stays in reach while the sections scroll under it.
        h.div.class("sticky bottom-0 z-10 -mt-2 bg-background pt-2 pb-4 sm:pb-6").children(
          h.div
            .class(
              "flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-lg border border-border bg-card px-5 py-3 sm:px-6",
            )
            .children(
              model.submitError === null
                ? h.p
                    .class("min-w-0 text-[13px] text-pretty text-muted-foreground max-sm:sr-only")
                    .children(
                      editing
                        ? "Saving replaces every field. The webhook URL stays the same."
                        : "Fields marked * are required. The webhook URL appears once it is created.",
                    )
                : ErrorAlert(h, "min-w-0 flex-1").children(model.submitError),
              Button(h, { props: { type: "submit", disabled: saving } })
                .class("ml-auto max-sm:w-full")
                .children(saving ? "Saving…" : editing ? "Save automation" : "Create automation"),
            ),
        ),
      );
  },
});

/** The form with its Command and query provided; they need `AutoClient`. */
export const AutomationForm = AutomationFormNoDeps.pipe(
  Component.provide([SaveAutomation.layer, ListSecrets.layer]),
);
