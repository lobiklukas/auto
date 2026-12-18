/** The secrets page's view: the create form and the list with each secret's inline editor. */
import { Redacted } from "effect";
import type { AsyncResult } from "effect/reactivity";
import type { Validation } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { fieldDescriptionId, Input, inputClass } from "@/components/ui/input";
import { formatTimestamp } from "@/lib/format";
import { failureMessage, isLoading, valueOr } from "@/lib/results";
import type { AutoClientError } from "../../../client/AutoClient.ts";
import type { Automation } from "../../../domain/Automation.ts";
import type { Secret } from "../../../domain/Secret.ts";
import { CreateSecret, DeleteSecret, UpdateSecret } from "./commands.ts";
import {
  NewSecretValidation,
  type SecretEdit,
  SecretsMessage,
  type SecretsModel,
  usedByNames,
} from "./SecretsModel.ts";

type H = Html.H<SecretsMessage>;

/** What the page's queries hold. */
export type SecretsData = {
  readonly secrets: AsyncResult.AsyncResult<ReadonlyArray<Secret>, AutoClientError>;
  readonly automations: AsyncResult.AsyncResult<ReadonlyArray<Automation>, AutoClientError>;
};

const errorOf = <A>(field: Validation.Field<A>): string | null =>
  field._tag === "Invalid" ? (field.errors[0] ?? null) : null;

const FieldError = (h: H, id: string, error: string | null) =>
  error !== null &&
  h.p.attr("id", fieldDescriptionId(id)).class("text-sm text-destructive").children(error);

const CreateForm = (h: H, model: SecretsModel) => {
  const { fields } = NewSecretValidation.validate(model.newSecret);
  const nameError = errorOf(fields.name);
  const valueError = errorOf(fields.value);
  const creating = h.isRunning(CreateSecret);
  return h.form
    .attr("aria-label", "Create secret")
    .attr("novalidate", "")
    .class("flex flex-col gap-3 rounded-xl border border-border bg-card p-5 shadow-card")
    .on("submit", SecretsMessage.SubmittedNewSecret())
    .children(
      h.h3.class("text-base font-medium").children("Create secret"),
      Input(h, {
        id: "secret-name",
        label: "Name",
        value: model.newSecret.values.name,
        invalid: nameError !== null,
        hasExternalDescription: nameError !== null,
        onUpdate: (value) => SecretsMessage.UpdatedNewField({ field: "name", value }),
      }).attr("placeholder", "GH_TOKEN"),
      FieldError(h, "secret-name", nameError),
      h.div.class("flex flex-col gap-1.5").children(
        h.label.attr("for", "secret-value").class("text-sm font-medium").children("Value"),
        h.input
          .id("secret-value")
          .class(inputClass)
          .attrs({
            type: "password",
            autocomplete: "off",
            "aria-invalid": valueError === null ? undefined : "true",
            "aria-describedby":
              valueError === null ? undefined : fieldDescriptionId("secret-value"),
          })
          .value(Redacted.value(model.newSecret.values.value))
          .on("input", ({ value }) =>
            SecretsMessage.UpdatedNewValue({ value: Redacted.make(value) }),
          ),
      ),
      FieldError(h, "secret-value", valueError),
      Input(h, {
        id: "secret-description",
        label: "Description",
        value: model.newSecret.values.description,
        onUpdate: (value) => SecretsMessage.UpdatedNewField({ field: "description", value }),
      }),
      model.createError !== null &&
        h.p.attr("role", "alert").class("text-sm text-destructive").children(model.createError),
      h.div.children(
        Button(h, { props: { type: "submit", disabled: creating } }).children(
          creating ? "Creating…" : "Create secret",
        ),
      ),
    );
};

const EditForm = (h: H, secret: Secret, edit: SecretEdit) => {
  const saving = h.isRunning(UpdateSecret);
  const inputId = `secret-edit-${secret.id}`;
  const rotate = edit.mode === "rotate";
  return h.form
    .attr("aria-label", rotate ? `Rotate ${secret.name}` : `Describe ${secret.name}`)
    .attr("novalidate", "")
    .class("flex flex-col gap-2 rounded-lg bg-muted/60 p-3")
    .on("submit", SecretsMessage.SubmittedEdit())
    .children(
      h.label
        .attr("for", inputId)
        .class("text-sm font-medium")
        .children(rotate ? "New value" : "New description"),
      rotate
        ? h.input
            .id(inputId)
            .class(inputClass)
            .attrs({ type: "password", autocomplete: "off" })
            .value(Redacted.value(edit.value))
            .on("input", ({ value }) =>
              SecretsMessage.UpdatedEditValue({ value: Redacted.make(value) }),
            )
        : h.input
            .id(inputId)
            .class(inputClass)
            .value(edit.description)
            .on("input", ({ value }) => SecretsMessage.UpdatedEditDescription({ value })),
      edit.error !== null &&
        h.p.attr("role", "alert").class("text-sm text-destructive").children(edit.error),
      h.div.class("flex gap-2").children(
        Button(h, { size: "sm", props: { type: "submit", disabled: saving } }).children(
          saving ? "Saving…" : rotate ? "Save value" : "Save description",
        ),
        Button(h, {
          variant: "ghost",
          size: "sm",
          props: { type: "button" },
          onPress: SecretsMessage.ClickedCancelEdit(),
        }).children("Cancel"),
      ),
    );
};

/** Delete asks first: a deleted value cannot be brought back. */
const DeleteControls = (h: H, model: SecretsModel, secret: Secret) => {
  if (model.confirmingDelete === secret.id) {
    return [
      Button(h, {
        variant: "destructive",
        size: "sm",
        props: { type: "button" },
        onPress: SecretsMessage.ConfirmedDeleteSecret({ id: secret.id, name: secret.name }),
      })
        .attr("aria-label", `Confirm delete ${secret.name}`)
        .children("Confirm delete"),
      Button(h, {
        variant: "ghost",
        size: "sm",
        props: { type: "button" },
        onPress: SecretsMessage.ClickedKeepSecret(),
      })
        .attr("aria-label", `Keep ${secret.name}`)
        .children("Keep"),
    ];
  }
  const deleting = h.isRunning(DeleteSecret, { id: secret.id });
  return [
    Button(h, {
      variant: "destructive",
      size: "sm",
      props: { type: "button", disabled: deleting },
      onPress: SecretsMessage.ClickedDeleteSecret({ id: secret.id }),
    })
      .attr("aria-label", `Delete ${secret.name}`)
      .children(deleting ? "Deleting…" : "Delete"),
  ];
};

const SecretRow = (
  h: H,
  model: SecretsModel,
  automations: ReadonlyArray<Automation>,
  secret: Secret,
) => {
  const users = usedByNames(automations, secret);
  const deleteError = model.deleteError?.id === secret.id ? model.deleteError : null;
  return h.article
    .class("flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-card")
    .children(
      h.div.class("flex flex-wrap items-start justify-between gap-3").children(
        h.div
          .class("min-w-0")
          .children(
            h.h3.class("font-mono text-sm font-medium").children(secret.name),
            secret.description !== "" &&
              h.p.class("mt-1 text-sm text-muted-foreground").children(secret.description),
          ),
        h.div.class("flex flex-wrap gap-2").children(
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { type: "button" },
            onPress: SecretsMessage.ClickedRotate({ id: secret.id }),
          })
            .attr("aria-label", `Rotate ${secret.name}`)
            .children("Rotate"),
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { type: "button" },
            onPress: SecretsMessage.ClickedEditDescription({
              id: secret.id,
              description: secret.description,
            }),
          })
            .attr("aria-label", `Edit description of ${secret.name}`)
            .children("Edit description"),
          ...DeleteControls(h, model, secret),
        ),
      ),
      h.dl
        .class("grid grid-cols-2 gap-x-4 gap-y-1 text-sm")
        .children(
          h.dt.class("text-muted-foreground").children("Used by"),
          h.dd.children(users.length === 0 ? "No automation" : users.join(", ")),
          h.dt.class("text-muted-foreground").children("Last used"),
          h.dd
            .class("font-mono")
            .children(secret.lastUsedAt === null ? "never" : formatTimestamp(secret.lastUsedAt)),
          h.dt.class("text-muted-foreground").children("Updated"),
          h.dd.class("font-mono").children(formatTimestamp(secret.updatedAt)),
        ),
      deleteError !== null &&
        h.p
          .attr("role", "alert")
          .class("text-sm text-destructive")
          .children(
            deleteError.inUse
              ? `${secret.name} is used by ${users.length === 0 ? "an automation" : users.join(", ")}: remove it from them first.`
              : deleteError.reason,
          ),
      model.edit?.id === secret.id && EditForm(h, secret, model.edit),
    );
};

const SecretList = (h: H, model: SecretsModel, data: SecretsData) => {
  if (isLoading(data.secrets)) {
    return h.p.class("text-sm text-muted-foreground").children("Loading secrets…");
  }
  const secrets = valueOr(data.secrets, []);
  if (secrets.length === 0) {
    return Empty(h).children(
      Empty.Header(h).children(
        Empty.Title(h).children("No secrets yet"),
        Empty.Description(h).children(
          "Create a secret, then choose it in an automation's form to hand it to its runs.",
        ),
      ),
    );
  }
  // Without the automations, a secret's users show as ids.
  const automations = valueOr(data.automations, []);
  return h.ul
    .attr("aria-label", "Secret list")
    .class("flex flex-col gap-3")
    .children(
      secrets.map((secret) =>
        h.li.key(secret.id).children(SecretRow(h, model, automations, secret)),
      ),
    );
};

export const SecretsView = (h: H, model: SecretsModel, data: SecretsData) => {
  const secretsError = failureMessage(data.secrets);
  return h.section
    .attr("aria-label", "Secrets")
    .class("flex flex-col gap-4")
    .children(
      h.h2.class("text-lg font-medium").children("Secrets"),
      h.p
        .class("max-w-2xl text-sm text-muted-foreground")
        .children(
          "Values are encrypted on the server and only handed to the runs that use them; they are never shown again.",
        ),
      model.notice !== null &&
        h.p
          .attr("role", "status")
          .class("rounded-lg border border-border bg-card px-3 py-2 text-sm")
          .children(model.notice),
      secretsError !== null &&
        h.p.attr("role", "alert").class("text-sm text-destructive").children(secretsError),
      h.div
        .class("grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]")
        .children(h.div.children(SecretList(h, model, data)), h.div.children(CreateForm(h, model))),
    );
};
