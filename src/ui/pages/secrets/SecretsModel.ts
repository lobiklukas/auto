/**
 * The secrets page's messages, Model and create-form validation. Typed values
 * are `Redacted` from the input on, so the message log and devtools never
 * show them, and they are dropped once the API took them.
 */
import { Redacted, Schema } from "effect";
import { UiSchema, Validation } from "effect/ui";
import { Automation } from "../../../domain/Automation.ts";
import { SecretId } from "../../../domain/Ids.ts";
import { Secret, SecretName } from "../../../domain/Secret.ts";

export const Value = Schema.Redacted(Schema.String);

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
  value: { value: Value, required: "Value is required" },
  description: { rules: [] },
});

export const NewSecretField = Schema.Literals(["name", "description"]);

/** The inline editor of one secret: a new value, or a new description. */
export const SecretEdit = Schema.Struct({
  id: SecretId,
  mode: Schema.Literals(["rotate", "describe"]),
  value: Value,
  description: Schema.String,
  error: Schema.NullOr(Schema.String),
});
export type SecretEdit = typeof SecretEdit.Type;

export const SecretsMessage = UiSchema.TaggedEnum({
  SucceededLoadSecrets: { secrets: Schema.Array(Secret) },
  FailedLoadSecrets: { reason: Schema.String },
  SucceededLoadAutomations: { automations: Schema.Array(Automation) },
  FailedLoadAutomations: { reason: Schema.String },
  UpdatedNewField: { field: NewSecretField, value: Schema.String },
  UpdatedNewValue: { value: Value },
  SubmittedNewSecret: {},
  SucceededCreateSecret: { secret: Secret },
  FailedCreateSecret: { reason: Schema.String },
  ClickedRotate: { id: SecretId },
  ClickedEditDescription: { id: SecretId },
  ClickedCancelEdit: {},
  UpdatedEditValue: { value: Value },
  UpdatedEditDescription: { value: Schema.String },
  SubmittedEdit: {},
  SucceededUpdateSecret: { secret: Secret },
  FailedUpdateSecret: { reason: Schema.String },
  ClickedDeleteSecret: { id: SecretId },
  SucceededDeleteSecret: { id: SecretId },
  FailedDeleteSecret: { id: SecretId, reason: Schema.String, inUse: Schema.Boolean },
});
export type SecretsMessage = typeof SecretsMessage.Type;

export const SecretsModel = Schema.Struct({
  secrets: Schema.Array(Secret),
  secretsError: Schema.NullOr(Schema.String),
  /** To name the automations a secret is used by. */
  automations: Schema.Array(Automation),
  newSecret: NewSecretValidation.State,
  createError: Schema.NullOr(Schema.String),
  edit: Schema.NullOr(SecretEdit),
  /** Why a secret could not be deleted, shown on its row; `inUse` is the API's 409 SecretInUse. */
  deleteError: Schema.NullOr(
    Schema.Struct({ id: SecretId, reason: Schema.String, inUse: Schema.Boolean }),
  ),
  notice: Schema.NullOr(Schema.String),
});
export type SecretsModel = typeof SecretsModel.Type;

export const emptyNewSecret = () =>
  NewSecretValidation.init({ name: "", value: Redacted.make(""), description: "" });

export const initModel = (): SecretsModel => ({
  secrets: [],
  secretsError: null,
  automations: [],
  newSecret: emptyNewSecret(),
  createError: null,
  edit: null,
  deleteError: null,
  notice: null,
});

/** The names of the automations a secret is used by (an id when it is not loaded). */
export const usedByNames = (model: SecretsModel, secret: Secret): ReadonlyArray<string> =>
  secret.usedBy.map(
    (id) => model.automations.find((automation) => automation.id === id)?.name ?? id,
  );
