/**
 * The create-secret form. It is a leaf component: its typed value is
 * `Redacted`, which keeps the whole component's state out of history restore,
 * so the page around it keeps its own.
 */
import { Effect, Option, Redacted, Schema } from "effect";
import { Command, Component, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { panelClass } from "@/components/layout";
import { Icon } from "@/components/ui/icon";
import {
  fieldLabelClass,
  fieldWrapperClass,
  Input,
  inputClass,
  requiredLabelClass,
} from "@/components/ui/input";
import { Description, describedBy, errorOf } from "@/lib/fields";
import { AutoClient } from "../../../client/AutoClient.ts";
import { Secret, SecretInput, SecretName } from "../../../domain/Secret.ts";
import { SecretsTag } from "../../secrets/ListSecrets.ts";
import { TypedValue } from "./SecretsModel.ts";

export const NewSecretValidation = Validation.make({
  name: {
    required: "Name is required",
    rules: [
      Validation.Rule.fromSchema(
        SecretName,
        "Use capital letters, digits and underscores, not starting with a digit",
      ),
    ],
  },
  value: { value: TypedValue, required: "Value is required" },
  description: { rules: [] },
});

const TextField = Schema.Literals(["name", "description"]);

export const NewSecretFormMessage = UiSchema.TaggedEnum({
  UpdatedField: { field: TextField, value: Schema.String },
  UpdatedValue: { value: TypedValue },
  SubmittedForm: {},
  SucceededCreateSecret: { secret: Secret },
  FailedCreateSecret: { reason: Schema.String },
});
export type NewSecretFormMessage = typeof NewSecretFormMessage.Type;

export const NewSecretFormEvents = UiSchema.TaggedEnum({ Created: { secret: Secret } });

export class CreateSecret extends Command.Service<CreateSecret>()("auto/secrets/CreateSecret", {
  args: { input: SecretInput },
  success: NewSecretFormMessage,
  invalidates: () => [SecretsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ input }) =>
        client.createSecret(input).pipe(
          Effect.match({
            onSuccess: (secret) => NewSecretFormMessage.SucceededCreateSecret({ secret }),
            onFailure: (error) =>
              NewSecretFormMessage.FailedCreateSecret({ reason: error.message }),
          }),
        );
    }),
  );
}

const emptyForm = () =>
  NewSecretValidation.init({ name: "", value: Redacted.make(""), description: "" });

/** The form as defined, requiring its Command. Tests resolve it by hand. */
export const NewSecretFormNoDeps = Html.component({
  name: "NewSecretForm",
  model: Schema.Struct({
    form: NewSecretValidation.State,
    error: Schema.NullOr(Schema.String),
  }),
  message: NewSecretFormMessage,
  events: NewSecretFormEvents,
}).make({
  init: () => ({ form: emptyForm(), error: null }),
  update: {
    UpdatedField: ($, { field, value }) =>
      $.evolve({ form: (form) => NewSecretValidation.change(form, field, value), error: null }),
    UpdatedValue: ($, { value }) =>
      $.evolve({ form: (form) => NewSecretValidation.change(form, "value", value), error: null }),
    SubmittedForm: ($) => {
      const form = NewSecretValidation.submit($.model.form);
      return Option.match(NewSecretValidation.validate(form).value, {
        onNone: () => $.evolve({ form: () => form }),
        onSome: ({ name, value, description }) =>
          $.evolve({ form: () => form, error: null }).run(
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
    // The form stops holding the value once the API took it.
    SucceededCreateSecret: ($, { secret }) =>
      $.set({ form: emptyForm(), error: null }).emit(NewSecretFormEvents.Created({ secret })),
    FailedCreateSecret: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) => {
    const { fields } = NewSecretValidation.validate(model.form);
    const nameError = errorOf(fields.name);
    const valueError = errorOf(fields.value);
    const creating = h.isRunning(CreateSecret);
    return h.form
      .attr("aria-label", "Create secret")
      .attr("novalidate", "")
      .class(panelClass, "flex flex-col gap-4 p-5")
      .on("submit", NewSecretFormMessage.SubmittedForm())
      .children(
        h.h3.class("text-base font-semibold tracking-[-0.01em]").children("Create secret"),
        h.div.class("flex flex-col gap-2").children(
          Input(h, {
            id: "secret-name",
            label: "Name",
            value: model.form.values.name,
            invalid: nameError !== null,
            required: true,
            hasExternalDescription: nameError !== null,
            onUpdate: (value) => NewSecretFormMessage.UpdatedField({ field: "name", value }),
          })
            .class("font-mono")
            .attr("placeholder", "GH_TOKEN")
            .attr("autocomplete", "off")
            .attr("spellcheck", "false"),
          Description(h, "secret-name", nameError, undefined),
        ),
        h.div.class("flex flex-col gap-2").children(
          h.div.class(fieldWrapperClass).children(
            h.label
              .attrs({ for: "secret-value", "data-slot": "label" })
              .class(fieldLabelClass, requiredLabelClass)
              .children("Value"),
            h.input
              .id("secret-value")
              .class(inputClass, "font-mono")
              .attrs({
                type: "password",
                autocomplete: "off",
                "aria-required": "true",
                ...describedBy("secret-value", valueError),
              })
              .value(Redacted.value(model.form.values.value))
              .on("input", ({ value }) =>
                NewSecretFormMessage.UpdatedValue({ value: Redacted.make(value) }),
              ),
          ),
          Description(h, "secret-value", valueError, undefined),
        ),
        Input(h, {
          id: "secret-description",
          label: "Description",
          value: model.form.values.description,
          onUpdate: (value) => NewSecretFormMessage.UpdatedField({ field: "description", value }),
        }).attr("placeholder", "What it is for"),
        model.error !== null && Alert(h).children(model.error),
        Button(h, { props: { type: "submit", disabled: creating } })
          .class("w-full")
          .children(
            Icon(h, creating ? "loader" : "plus").class(
              creating ? "size-4 animate-spin" : "size-4",
            ),
            creating ? "Creating…" : "Create secret",
          ),
      );
  },
});

/** The form with its Command provided; it needs `AutoClient`. */
export const NewSecretForm = NewSecretFormNoDeps.pipe(Component.provide(CreateSecret.layer));
