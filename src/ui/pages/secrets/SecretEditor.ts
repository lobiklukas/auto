/**
 * The inline editor of one secret: a new value (rotate) or a new description.
 * A leaf component, as its typed value is `Redacted` (see `NewSecretForm`).
 */
import { Effect, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { describedBy, fieldDescriptionId } from "@/lib/fields";
import { AutoClient } from "../../../client/AutoClient.ts";
import { SecretId } from "../../../domain/Ids.ts";
import { Secret, SecretUpdate } from "../../../domain/Secret.ts";
import { SecretsTag } from "../../secrets/ListSecrets.ts";
import { SecretEditMode, TypedValue } from "./SecretsModel.ts";

export const SecretEditorMessage = UiSchema.TaggedEnum({
  UpdatedValue: { value: TypedValue },
  UpdatedDescription: { value: Schema.String },
  SubmittedEdit: {},
  ClickedCancel: {},
  SucceededUpdateSecret: { secret: Secret },
  FailedUpdateSecret: { reason: Schema.String },
});
export type SecretEditorMessage = typeof SecretEditorMessage.Type;

export const SecretEditorEvents = UiSchema.TaggedEnum({
  Saved: { secret: Secret },
  RequestedClose: {},
});

/** Rotates the value or changes the description. */
export class UpdateSecret extends Command.Service<UpdateSecret>()("auto/secrets/UpdateSecret", {
  args: { id: SecretId, update: SecretUpdate },
  success: SecretEditorMessage,
  invalidates: () => [SecretsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id, update }) =>
        client.updateSecret(id, update).pipe(
          Effect.match({
            onSuccess: (secret) => SecretEditorMessage.SucceededUpdateSecret({ secret }),
            onFailure: (error) => SecretEditorMessage.FailedUpdateSecret({ reason: error.message }),
          }),
        );
    }),
  );
}

/** The editor as defined, requiring its Command. Tests resolve it by hand. */
export const SecretEditorNoDeps = Html.component({
  name: "SecretEditor",
  props: Schema.Struct({ secret: Secret, mode: SecretEditMode }),
  model: Schema.Struct({
    value: TypedValue,
    description: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: SecretEditorMessage,
  events: SecretEditorEvents,
}).make({
  init: ($) => ({ value: Redacted.make(""), description: $.props.secret.description, error: null }),
  update: {
    UpdatedValue: ($, { value }) => $.evolve({ value, error: null }),
    UpdatedDescription: ($, { value }) => $.evolve({ description: value, error: null }),
    SubmittedEdit: ($) => {
      const { id } = $.props.secret;
      if ($.props.mode === "describe") {
        return $.run(
          UpdateSecret.make({ id, update: { description: $.model.description.trim() } }),
        );
      }
      return Redacted.value($.model.value) === ""
        ? $.evolve({ error: "Enter the new value" })
        : $.run(UpdateSecret.make({ id, update: { value: $.model.value } }));
    },
    ClickedCancel: ($) => $.emit(SecretEditorEvents.RequestedClose()),
    SucceededUpdateSecret: ($, { secret }) => $.emit(SecretEditorEvents.Saved({ secret })),
    FailedUpdateSecret: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) => {
    const { secret, mode } = h.props;
    const saving = h.isRunning(UpdateSecret);
    const inputId = `secret-edit-${secret.id}`;
    const rotate = mode === "rotate";
    const invalid = describedBy(inputId, model.error);
    return h.form
      .attr("aria-label", rotate ? `Rotate ${secret.name}` : `Describe ${secret.name}`)
      .attr("novalidate", "")
      .class("flex flex-col gap-2 rounded-md border border-border-strong bg-raised p-3")
      .on("submit", SecretEditorMessage.SubmittedEdit())
      .children(
        Label(h, { class: "text-[13px]" })
          .attr("for", inputId)
          .children(rotate ? "New value" : "New description"),
        h.div.class("flex flex-col gap-2 sm:flex-row sm:items-center").children(
          rotate
            ? Input(h, {
                class: "font-mono sm:flex-1",
                props: { value: Redacted.value(model.value) },
                onUpdate: ({ value }) =>
                  SecretEditorMessage.UpdatedValue({ value: Redacted.make(value) }),
              }).attrs({
                id: inputId,
                type: "password",
                autocomplete: "off",
                "aria-required": "true",
                ...invalid,
              })
            : Input(h, {
                class: "sm:flex-1",
                props: { value: model.description },
                onUpdate: ({ value }) => SecretEditorMessage.UpdatedDescription({ value }),
              }).attrs({ id: inputId, ...invalid }),
          h.div.class("flex shrink-0 gap-2").children(
            Button(h, { props: { type: "submit", disabled: saving } }).children(
              saving ? "Saving…" : rotate ? "Save value" : "Save description",
            ),
            Button(h, {
              variant: "ghost",
              props: { type: "button" },
              onPress: SecretEditorMessage.ClickedCancel(),
            }).children("Cancel"),
          ),
        ),
        model.error !== null &&
          ErrorAlert(h).attr("id", fieldDescriptionId(inputId)).children(model.error),
      );
  },
});

/** The editor with its Command provided; it needs `AutoClient`. */
export const SecretEditor = SecretEditorNoDeps.pipe(Component.provide(UpdateSecret.layer));
