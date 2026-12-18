/**
 * Shared secrets: the list with what uses each one and when it was last used,
 * create, rotate the value, edit the description, delete (refused while an
 * automation uses it). Values go to the API and are never shown.
 */
import { Layer, Option, Redacted } from "effect";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Secret } from "../../../domain/Secret.ts";
import {
  CreateSecret,
  DeleteSecret,
  LoadSecrets,
  LoadSecretUsers,
  UpdateSecret,
} from "./commands.ts";
import { SecretsView } from "./secretViews.ts";
import {
  emptyNewSecret,
  initModel,
  NewSecretValidation,
  SecretsMessage,
  SecretsModel,
} from "./SecretsModel.ts";

const nameOf = (secrets: ReadonlyArray<Secret>, id: string): string =>
  secrets.find((secret) => secret.id === id)?.name ?? id;

/** The page as defined, requiring its Commands. Tests resolve them by hand. */
export const SecretsPageNoDeps = Html.component({
  name: "SecretsPage",
  model: SecretsModel,
  message: SecretsMessage,
}).make({
  init: ($) => $.set(initModel()).run(LoadSecrets.make(), LoadSecretUsers.make()),
  update: {
    SucceededLoadSecrets: ($, { secrets }) => $.evolve({ secrets, secretsError: null }),
    FailedLoadSecrets: ($, { reason }) => $.evolve({ secretsError: reason }),
    SucceededLoadAutomations: ($, { automations }) => $.evolve({ automations }),
    // Without the automations, a secret's users show as ids.
    FailedLoadAutomations: ($) => $.model,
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
      $.evolve({
        newSecret: () => emptyNewSecret(),
        notice: `Created secret ${secret.name}.`,
      }).run(LoadSecrets.make()),
    FailedCreateSecret: ($, { reason }) => $.evolve({ createError: reason }),
    ClickedRotate: ($, { id }) =>
      $.evolve({
        edit: { id, mode: "rotate", value: Redacted.make(""), description: "", error: null },
        notice: null,
      }),
    ClickedEditDescription: ($, { id }) =>
      $.evolve({
        edit: {
          id,
          mode: "describe",
          value: Redacted.make(""),
          description: $.model.secrets.find((secret) => secret.id === id)?.description ?? "",
          error: null,
        },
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
        secrets: $.model.secrets.map((existing) => (existing.id === secret.id ? secret : existing)),
        edit: null,
        notice:
          $.model.edit?.mode === "rotate"
            ? `Rotated ${secret.name}.`
            : `Updated the description of ${secret.name}.`,
      }),
    FailedUpdateSecret: ($, { reason }) =>
      $.evolve({ edit: (edit) => (edit === null ? null : { ...edit, error: reason }) }),
    ClickedDeleteSecret: ($, { id }) =>
      $.evolve({ deleteError: null, notice: null }).run(DeleteSecret.make({ id })),
    SucceededDeleteSecret: ($, { id }) =>
      $.evolve({
        secrets: $.model.secrets.filter((secret) => secret.id !== id),
        notice: `Deleted ${nameOf($.model.secrets, id)}.`,
      }),
    // A 409 means its users changed since the list was read: read them again.
    FailedDeleteSecret: ($, { id, reason, inUse }) => {
      const failed = $.evolve({ deleteError: { id, reason, inUse } });
      return inUse ? failed.run(LoadSecrets.make(), LoadSecretUsers.make()) : failed;
    },
  },
  head: () => [Head.title("Secrets")],
  view: SecretsView,
});

/** The page with its Commands provided; they need `AutoClient`. */
export const SecretsPage = SecretsPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      LoadSecrets.layer,
      LoadSecretUsers.layer,
      CreateSecret.layer,
      UpdateSecret.layer,
      DeleteSecret.layer,
    ),
  ),
);
