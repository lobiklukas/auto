/**
 * An automation: a link to a repository (or local folder), the `.auto` folder
 * inside it, its env and secret bindings, its trigger, and its run policy. The
 * workflow itself is defined by `<autoDir>/auto.config.ts`.
 */
import { Schema } from "effect";
import { AutomationId, Timestamp } from "./Ids.ts";
import { SecretName } from "./Secret.ts";
import { Trigger } from "./Trigger.ts";

/** One plain (non-secret) environment variable. */
export const EnvVar = Schema.Struct({
  key: Schema.String,
  value: Schema.String,
});
export type EnvVar = typeof EnvVar.Type;

export const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Selects a shared secret; `env` defaults to the secret's name. */
export const SecretBinding = Schema.Struct({
  secret: SecretName,
  env: Schema.optional(Schema.String),
});
export type SecretBinding = typeof SecretBinding.Type;

/**
 * At queue time, a run with the same dedupe key is returned instead of a new
 * one: `active` matches a queued or running run, `active-or-succeeded` also a
 * succeeded one, `none` never matches.
 */
export const DedupePolicy = Schema.Literals(["none", "active", "active-or-succeeded"]);
export type DedupePolicy = typeof DedupePolicy.Type;

export const Automation = Schema.Struct({
  id: AutomationId,
  name: Schema.String,
  /** A local directory path (relative to the executor's cwd) or a git URL. */
  repo: Schema.String,
  /** Branch or sha to check out; null = the default branch. */
  ref: Schema.NullOr(Schema.String),
  autoDir: Schema.String,
  env: Schema.Array(EnvVar),
  secrets: Schema.Array(SecretBinding),
  trigger: Trigger,
  /** Max running runs of this automation. */
  concurrency: Schema.Int,
  /** The executor restarts a lost run up to this many attempts. */
  maxAttempts: Schema.Int,
  dedupe: DedupePolicy,
  /** A disabled automation records deliveries as ignored. */
  enabled: Schema.Boolean,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Automation = typeof Automation.Type;

const automationFields = {
  name: Schema.String,
  repo: Schema.String,
  ref: Schema.optional(Schema.NullOr(Schema.String)),
  autoDir: Schema.optional(Schema.String),
  env: Schema.optional(Schema.Array(EnvVar)),
  secrets: Schema.optional(Schema.Array(SecretBinding)),
  trigger: Schema.optional(Trigger),
  concurrency: Schema.optional(Schema.Int),
  maxAttempts: Schema.optional(Schema.Int),
  dedupe: Schema.optional(DedupePolicy),
  enabled: Schema.optional(Schema.Boolean),
};

export const AutomationInput = Schema.Struct(automationFields);
export type AutomationInput = typeof AutomationInput.Type;

/** PATCH semantics: absent keys keep their value, arrays replace. */
export const AutomationPatch = Schema.Struct({
  ...automationFields,
  name: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String),
});
export type AutomationPatch = typeof AutomationPatch.Type;

export const DEFAULT_AUTO_DIR = ".auto";
export const DEFAULT_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 32;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const MAX_ATTEMPTS_LIMIT = 10;
export const DEFAULT_DEDUPE: DedupePolicy = "active";

/** Validation limits shared by the core services and the UI form. */
export const MAX_AUTOMATION_NAME_CHARS = 120;
export const AUTO_DIR_PATTERN = /^(?!\/)(?!.*\.\.).+$/;

export class InvalidAutomation extends Schema.TaggedError<InvalidAutomation>()(
  "InvalidAutomation",
  { message: Schema.String },
) {}

export class AutomationNotFound extends Schema.TaggedError<AutomationNotFound>()(
  "AutomationNotFound",
  { id: Schema.String },
) {}

export class AutomationStorageError extends Schema.TaggedError<AutomationStorageError>()(
  "AutomationStorageError",
  { message: Schema.String },
) {}

/** The env var a binding sets: its `env`, or the secret's name. */
export const bindingEnv = (binding: SecretBinding): string => binding.env ?? binding.secret;
