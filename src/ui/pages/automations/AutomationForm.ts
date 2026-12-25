/**
 * The automation form: creates an automation, or edits one (every field is
 * sent, as the form shows the whole automation): its trigger, workflow, secrets
 * and variables, and run policy, with a live preview beside them. It emits
 * `Saved`, with the automation the API stored, once the API took it.
 */
import { Effect, Option, Result, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Renderer } from "effect/ui";
import { Html } from "effect/ui/html";
import { failureMessage } from "@/lib/results";
import { AutoClient } from "../../../client/AutoClient.ts";
import { Automation, AutomationInput } from "../../../domain/Automation.ts";
import { AutomationId } from "../../../domain/Ids.ts";
import { AutomationsTag } from "../../automations/ListAutomations.ts";
import { ListSecrets, SecretsTag } from "../../secrets/ListSecrets.ts";
import {
  AutomationValidation,
  automationInputOf,
  cronOf,
  type FormRows,
  formOf,
  type KeyValueList,
  type KeyValueRow,
  nameFromRepo,
  narrows,
  rowErrors,
  type ScheduleSlot,
  withFilter,
  withLevel,
} from "./automationFormState.ts";
import {
  AutomationFormEvents,
  AutomationFormMessage,
  AutomationFormModel,
} from "./AutomationFormModel.ts";
import { RunFields, WorkflowFields } from "./formFields.ts";
import { FormPreview } from "./formPreview.ts";
import { NotifyFields } from "./notifyFields.ts";
import { AccessFields, NewSecretSheet } from "./secretFields.ts";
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

const FormElement = Html.ref("AutomationForm.form", "form");

/**
 * Focuses the first control the submit marked invalid, in the order the form
 * shows them, and scrolls it to the middle, clear of the header and the submit
 * bar. Without it a problem further up goes unseen.
 */
export const FocusFirstProblem = Command.make(
  "auto/automationForm/FocusFirstProblem",
  { args: {} },
  () =>
    Renderer.Refs.use((refs) => refs.lookup(FormElement)).pipe(
      Effect.map(
        Option.map((form) => {
          const control = form.querySelector<HTMLElement>('[aria-invalid="true"]');
          control?.focus({ preventScroll: true });
          control?.scrollIntoView({ block: "center" });
        }),
      ),
      Effect.asVoid,
    ),
);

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
  init: ($) => {
    const { form, rows } = formOf($.props.automation);
    return {
      form,
      rows,
      submitError: null,
      // A part that says something other than its default starts unfolded.
      shown: [
        ...(narrows(form.values, rows) ? (["filters"] as const) : []),
        ...(rows.enabled ? [] : (["runs"] as const)),
      ],
      preview: "does" as const,
      newSecretFor: null,
    };
  },
  update: {
    UpdatedField: ($, { field, value }) => {
      const { values } = $.model.form;
      const form = AutomationValidation.change($.model.form, field, value);
      // A new automation is named after its repository until it is given another name.
      const follows =
        field === "repo" &&
        $.props.automation === null &&
        (values.name.trim() === "" || values.name === nameFromRepo(values.repo));
      return $.evolve({
        form: () =>
          follows ? AutomationValidation.change(form, "name", nameFromRepo(value)) : form,
        // A blank filter matches everything: it is left out.
        rows: (rows) =>
          field === "projects" || field === "environments"
            ? withFilter(rows, field, value.trim() !== "")
            : rows,
        submitError: null,
      });
    },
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
    ClickedClearFilter: ($, { filter }) =>
      $.evolve({ rows: (rows) => withFilter(rows, filter, false) }),
    ToggledLevel: ($, { level, selected }) =>
      $.evolve({ rows: (rows) => withLevel(rows, level, selected) }),
    ToggledUnhandledOnly: ($, { selected }) =>
      $.evolve({ rows: (rows) => ({ ...rows, unhandledOnly: selected }) }),
    PickedRhythm: ($, { rhythm }) => {
      const { slot } = $.model.rows;
      return $.evolve({
        rows: (rows) => ({ ...rows, rhythm }),
        // "Cron" starts from what the rhythm before it said.
        form: (form) =>
          rhythm === "custom"
            ? form
            : AutomationValidation.change(form, "cron", cronOf(rhythm, slot)),
      });
    },
    UpdatedSlot: ($, { field, value }) => {
      const { rhythm } = $.model.rows;
      const slot: ScheduleSlot = { ...$.model.rows.slot, [field]: value };
      return $.evolve({
        rows: (rows) => ({ ...rows, slot }),
        form: (form) =>
          rhythm === "custom"
            ? form
            : AutomationValidation.change(form, "cron", cronOf(rhythm, slot)),
      });
    },
    ClickedShowPart: ($, { part }) =>
      $.evolve({ shown: (shown) => (shown.includes(part) ? shown : [...shown, part]) }),
    SelectedPreview: ($, { tab }) => $.evolve({ preview: tab }),
    RequestedNewSecret: ($, { target }) => $.evolve({ newSecretFor: target }),
    RequestedCloseNewSecret: ($) => $.evolve({ newSecretFor: null }),
    CreatedSecret: ($, { secret }) => {
      const target = $.model.newSecretFor;
      const closed = $.evolve({ newSecretFor: null });
      if (target === null) return closed;
      return target === "bindings"
        ? closed.evolve({
            rows: (rows) => ({
              ...rows,
              bindings: [...rows.bindings, { secret: secret.name, env: "" }],
            }),
          })
        : closed.evolve({
            form: (form) => AutomationValidation.change(form, target, secret.name),
          });
    },
    SubmittedAutomationForm: ($) => {
      const form = AutomationValidation.submit($.model.form);
      const submitted = $.evolve({ form: () => form, submitError: null });
      const refused = submitted.run(FocusFirstProblem.make({}).pipe(Command.asNoop));
      return Option.match(AutomationValidation.validate(form).value, {
        onNone: () => refused,
        onSome: (values) =>
          // Each row's problem shows on its input; what the domain refuses shows under the form.
          rowErrors(values, $.model.rows).size > 0
            ? refused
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
    const { automation } = h.props;
    const view = {
      automation,
      model,
      fields: AutomationValidation.validate(model.form).fields,
      secrets: AsyncResult.getOrElse(h.queries.secrets, () => []),
      secretsError: failureMessage(h.queries.secrets),
      rowErrors: model.form.submitted
        ? rowErrors(model.form.values, model.rows)
        : new Map<string, string>(),
    };
    return h.div.children(
      h.form
        .ref(FormElement)
        .attr("aria-label", automation === null ? "Create automation" : "Edit automation")
        .attr("novalidate", "")
        .class(
          "grid items-start gap-x-10 gap-y-6 xl:grid-cols-[minmax(0,1fr)_22rem] 2xl:grid-cols-[minmax(0,1fr)_25rem]",
        )
        .on("submit", AutomationFormMessage.SubmittedAutomationForm())
        .children(
          h.div
            .class("@container min-w-0")
            .children(
              TriggerFields(h, view),
              WorkflowFields(h, view),
              AccessFields(h, view),
              RunFields(h, view, ...NotifyFields(h, view)),
            ),
          FormPreview(h, view, h.isRunning(SaveAutomation)),
        ),
      // Beside the form, not in it: it holds a form of its own.
      NewSecretSheet(h, model.newSecretFor),
    );
  },
});

/** The form with its Command and query provided; they need `AutoClient`. */
export const AutomationForm = AutomationFormNoDeps.pipe(
  Component.provide([SaveAutomation.layer, ListSecrets.layer]),
);
