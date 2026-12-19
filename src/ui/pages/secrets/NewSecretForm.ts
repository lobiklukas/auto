/**
 * The create-secret form. It is a leaf component: its typed value is
 * `Redacted`, which keeps the whole component's state out of history restore,
 * so the page around it keeps its own.
 */
import { Effect, Option, Redacted, Schema } from "effect";
import { Command, Component, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Description, describedBy, errorOf } from "@/lib/fields";
import { Icon } from "@/lib/icon";
import { Loader2Icon, PlusIcon } from "@/lib/icons";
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

/** A required field's label: a star for the eye; the control's `aria-required` tells screen readers. */
const requiredLabelClass = "after:-ml-1 after:text-faint after:content-['*']";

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
    return Card(h).children(
      CardHeader(h).children(
        h.h2.class("text-sm font-semibold").children("Create secret"),
        CardDescription(h, { class: "text-[13px]" }).children(
          "The value is write-only: you can rotate it later, never read it.",
        ),
      ),
      CardContent(h).children(
        h.form
          .attr("aria-label", "Create secret")
          .attr("novalidate", "")
          .on("submit", NewSecretFormMessage.SubmittedForm())
          .children(
            FieldGroup(h, { class: "gap-4" }).children(
              Field(h, { class: "gap-2" }).children(
                FieldLabel(h, { class: requiredLabelClass })
                  .attr("for", "secret-name")
                  .children("Name"),
                Input(h, {
                  class: "font-mono",
                  props: { value: model.form.values.name },
                  onUpdate: ({ value }) =>
                    NewSecretFormMessage.UpdatedField({ field: "name", value }),
                }).attrs({
                  id: "secret-name",
                  placeholder: "GH_TOKEN",
                  autocomplete: "off",
                  spellcheck: "false",
                  "aria-required": "true",
                  ...describedBy("secret-name", nameError),
                }),
                Description(h, "secret-name", nameError, undefined),
              ),
              Field(h, { class: "gap-2" }).children(
                FieldLabel(h, { class: requiredLabelClass })
                  .attr("for", "secret-value")
                  .children("Value"),
                Input(h, {
                  class: "font-mono",
                  props: { value: Redacted.value(model.form.values.value) },
                  onUpdate: ({ value }) =>
                    NewSecretFormMessage.UpdatedValue({ value: Redacted.make(value) }),
                }).attrs({
                  id: "secret-value",
                  type: "password",
                  autocomplete: "off",
                  "aria-required": "true",
                  ...describedBy("secret-value", valueError),
                }),
                Description(h, "secret-value", valueError, undefined),
              ),
              Field(h, { class: "gap-2" }).children(
                FieldLabel(h).attr("for", "secret-description").children("Description"),
                Input(h, {
                  props: { value: model.form.values.description },
                  onUpdate: ({ value }) =>
                    NewSecretFormMessage.UpdatedField({ field: "description", value }),
                }).attrs({ id: "secret-description", placeholder: "What it is for" }),
              ),
              model.error !== null && ErrorAlert(h).children(model.error),
              Button(h, {
                class: "w-full",
                props: { type: "submit", disabled: creating },
              }).children(
                Icon(h, creating ? Loader2Icon : PlusIcon, {
                  class: creating ? "size-3.5 animate-spin" : "size-3.5",
                }),
                creating ? "Creating…" : "Create secret",
              ),
            ),
          ),
      ),
    );
  },
});

/** The form with its Command provided; it needs `AutoClient`. */
export const NewSecretForm = NewSecretFormNoDeps.pipe(Component.provide(CreateSecret.layer));
