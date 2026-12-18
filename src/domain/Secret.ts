/**
 * A shared, reusable secret. Its value is encrypted at rest and never leaves
 * the server except to an executor that has claimed a run bound to it.
 */
import { Schema } from "effect";
import { AutomationId, SecretId, Timestamp } from "./Ids.ts";

/** Also the default env var name of a binding. */
const SECRET_NAME_PATTERN = /^[A-Z_][A-Z0-9_]{0,127}$/;
export const SecretName = Schema.String.pipe(Schema.check(Schema.isPattern(SECRET_NAME_PATTERN)));
export type SecretName = typeof SecretName.Type;

const MAX_SECRET_VALUE_CHARS = 65_536;

/** A secret's value: a string on the wire, `Redacted` once decoded, so it never shows in logs or errors. */
export const SecretValue = Schema.RedactedFromValue(
  Schema.String.pipe(Schema.check(Schema.isBetweenLength(1, MAX_SECRET_VALUE_CHARS))),
);
export type SecretValue = typeof SecretValue.Type;

export const Secret = Schema.Struct({
  id: SecretId,
  name: SecretName,
  description: Schema.String,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  lastUsedAt: Schema.NullOr(Timestamp),
  /** Computed on read: the automations whose bindings or trigger name this secret. */
  usedBy: Schema.Array(AutomationId),
});
export type Secret = typeof Secret.Type;

export const SecretInput = Schema.Struct({
  name: SecretName,
  value: SecretValue,
  description: Schema.optional(Schema.String),
});
export type SecretInput = typeof SecretInput.Type;

/** Rotate and/or describe; the name is immutable. */
export const SecretUpdate = Schema.Struct({
  value: Schema.optional(SecretValue),
  description: Schema.optional(Schema.String),
});
export type SecretUpdate = typeof SecretUpdate.Type;

export class SecretNotFound extends Schema.TaggedError<SecretNotFound>()("SecretNotFound", {
  id: Schema.String,
}) {}

export class SecretNameTaken extends Schema.TaggedError<SecretNameTaken>()("SecretNameTaken", {
  name: Schema.String,
}) {}

export class SecretInUse extends Schema.TaggedError<SecretInUse>()("SecretInUse", {
  id: Schema.String,
  usedBy: Schema.Array(AutomationId),
}) {}

export class SecretStorageError extends Schema.TaggedError<SecretStorageError>()(
  "SecretStorageError",
  { message: Schema.String },
) {}
