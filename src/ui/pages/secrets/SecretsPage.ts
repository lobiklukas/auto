/**
 * Shared secrets: the list with what uses each one and when it was last used,
 * create, rotate the value, edit the description, delete (confirmed, and
 * refused while an automation uses it). Values go to the API and are never
 * shown.
 */
import { Layer, Option, Redacted } from "effect";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { ListAutomations } from "../../automations/ListAutomations.ts";
import { ListSecrets } from "../../secrets/ListSecrets.ts";
import { CreateSecret, DeleteSecret, UpdateSecret } from "./commands.ts";
import { SecretsView } from "./secretViews.ts";
import {
  emptyNewSecret,
  initModel,
  NewSecretValidation,
  SecretsMessage,
  SecretsModel,
} from "./SecretsModel.ts";

/** The page as defined, requiring its Commands and queries. Tests resolve them by hand. */
export const SecretsPageNoDeps = Html.component({
  name: "SecretsPage",
  model: SecretsModel,
  message: SecretsMessage,
  queries: {
    secrets: { query: ListSecrets, args: () => ({}) },
    /** To name the automations a secret is used by. */
    automations: { query: ListAutomations, args: () => ({}) },
  },
}).make({
  init: () => initModel(),
  update: {
    UpdatedNewField: ($, { field, value }) =>
      $.evolve({
        newSecret: (form) => NewSecretValidation.change(form, field, value),
        createError: null,
        notice: null,
      }),
    UpdatedNewValue: ($, { value }) =>
      $.evolve({
        newSecret: (form) => NewSecretValidation.change(form, "value", value),
        createError: null,
        notice: null,
      }),
    SubmittedNewSecret: ($) => {
      const form = NewSecretValidation.submit($.model.newSecret);
      return Option.match(NewSecretValidation.validate(form).value, {
        onNone: () => $.evolve({ newSecret: () => form }),
        onSome: ({ name, value, description }) =>
          $.evolve({ newSecret: () => form, createError: null }).run(
            CreateSecret.make({
              input: {
                name: name.trim(),
                value,
                ...(description.trim() === "" ? {} : { description: description.trim() }),
              },
            }),
          ),
      });
    },
    SucceededCreateSecret: ($, { secret }) =>
      $.evolve({ newSecret: () => emptyNewSecret(), notice: `Created secret ${secret.name}.` }),
    FailedCreateSecret: ($, { reason }) => $.evolve({ createError: reason }),
    ClickedRotate: ($, { id }) =>
      $.evolve({
        edit: { id, mode: "rotate", value: Redacted.make(""), description: "", error: null },
        notice: null,
      }),
    ClickedEditDescription: ($, { id, description }) =>
      $.evolve({
        edit: { id, mode: "describe", value: Redacted.make(""), description, error: null },
        notice: null,
      }),
    ClickedCancelEdit: ($) => $.evolve({ edit: null }),
    UpdatedEditValue: ($, { value }) =>
      $.evolve({ edit: (edit) => (edit === null ? null : { ...edit, value, error: null }) }),
    UpdatedEditDescription: ($, { value }) =>
      $.evolve({
        edit: (edit) => (edit === null ? null : { ...edit, description: value, error: null }),
      }),
    SubmittedEdit: ($) => {
      const edit = $.model.edit;
      if (edit === null) return $.model;
      if (edit.mode === "rotate") {
        return Redacted.value(edit.value) === ""
          ? $.evolve({ edit: { ...edit, error: "Enter the new value" } })
          : $.run(UpdateSecret.make({ id: edit.id, update: { value: edit.value } }));
      }
      return $.run(
        UpdateSecret.make({ id: edit.id, update: { description: edit.description.trim() } }),
      );
    },
    SucceededUpdateSecret: ($, { secret }) =>
      $.evolve({
        edit: null,
        notice:
          $.model.edit?.mode === "rotate"
            ? `Rotated ${secret.name}.`
            : `Updated the description of ${secret.name}.`,
      }),
    FailedUpdateSecret: ($, { reason }) =>
      $.evolve({ edit: (edit) => (edit === null ? null : { ...edit, error: reason }) }),
    ClickedDeleteSecret: ($, { id }) =>
      $.evolve({ confirmingDelete: id, deleteError: null, notice: null }),
    ClickedKeepSecret: ($) => $.evolve({ confirmingDelete: null }),
    ConfirmedDeleteSecret: ($, { id, name }) =>
      $.evolve({ confirmingDelete: null }).run(DeleteSecret.make({ id, name })),
    SucceededDeleteSecret: ($, { name }) => $.evolve({ notice: `Deleted ${name}.` }),
    FailedDeleteSecret: ($, { id, reason, inUse }) =>
      $.evolve({ deleteError: { id, reason, inUse } }),
  },
  head: () => [Head.title("Secrets")],
  view: (h, model) =>
    SecretsView(h, model, { secrets: h.queries.secrets, automations: h.queries.automations }),
});

/** The page with its Commands and queries provided; they need `AutoClient`. */
export const SecretsPage = SecretsPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ListSecrets.layer,
      ListAutomations.layer,
      CreateSecret.layer,
      UpdateSecret.layer,
      DeleteSecret.layer,
    ),
  ),
);
