/**
 * The secrets page's messages and Model. Typed values live in the leaf
 * components `NewSecretForm` and `SecretEditor`, as `Redacted`, so the
 * message log and devtools never show them, and this page's state still
 * restores on Back. The secrets and automations themselves are the page's
 * query results, not Model state.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { SecretId } from "../../../domain/Ids.ts";
import { Secret, SecretName } from "../../../domain/Secret.ts";

/** A value as typed: `Redacted` from the input on. */
export const TypedValue = Schema.Redacted(Schema.String);

export const SecretEditMode = Schema.Literals(["rotate", "describe"]);

export const SecretsMessage = UiSchema.TaggedEnum({
  CreatedSecret: { secret: Secret },
  ClickedRotate: { id: SecretId },
  ClickedEditDescription: { id: SecretId },
  SavedSecretEditor: { secret: Secret },
  RequestedCloseSecretEditor: {},
  ClickedDeleteSecret: { id: SecretId },
  ClickedKeepSecret: {},
  ConfirmedDeleteSecret: { id: SecretId, name: SecretName },
  SucceededDeleteSecret: { name: SecretName },
  FailedDeleteSecret: { id: SecretId, reason: Schema.String, inUse: Schema.Boolean },
});
export type SecretsMessage = typeof SecretsMessage.Type;

export const SecretsModel = Schema.Struct({
  /** The secret whose inline editor is open, and what it edits. */
  editing: Schema.NullOr(Schema.Struct({ id: SecretId, mode: SecretEditMode })),
  /** The secret whose Delete waits for a confirmation. */
  confirmingDelete: Schema.NullOr(SecretId),
  /** Why a secret could not be deleted, shown on its row; `inUse` is the API's 409 SecretInUse. */
  deleteError: Schema.NullOr(
    Schema.Struct({ id: SecretId, reason: Schema.String, inUse: Schema.Boolean }),
  ),
  notice: Schema.NullOr(Schema.String),
});
export type SecretsModel = typeof SecretsModel.Type;

export const initModel = (): SecretsModel => ({
  editing: null,
  confirmingDelete: null,
  deleteError: null,
  notice: null,
});
