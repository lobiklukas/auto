/**
 * An automation: a link to a repository (or local folder), the `.auto` folder
 * inside it, its env and secret bindings, its trigger, and its run policy. The
 * workflow itself is defined by `<autoDir>/auto.config.ts`.
 */
import { Schema } from "effect";
import { AutomationId, Timestamp } from "./Ids.ts";
import { NotificationRule } from "./Notification.ts";
import { SecretName } from "./Secret.ts";
import { Trigger } from "./Trigger.ts";

export const DEFAULT_AUTO_DIR = ".auto";
export const DEFAULT_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 32;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const MAX_ATTEMPTS_LIMIT = 10;
export const MAX_AUTOMATION_NAME_CHARS = 120;

const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Relative, inside the repository: no leading `/`, no `..`. */
const AUTO_DIR_PATTERN = /^(?!\/)(?!.*\.\.).+$/;

/*
 * The field rules, shared by the HTTP decoding and the UI form. Strings are
 * trimmed before they are checked.
 */

/** An environment variable name. */
export const EnvName = Schema.Trim.pipe(
  Schema.check(
    Schema.isPattern(ENV_NAME_PATTERN, {
      message: "an env variable name is letters, digits and underscores, not starting with a digit",
    }),
  ),
);

export const AutomationName = Schema.Trim.pipe(
  Schema.check(
    Schema.isNonEmpty({ message: "name is required" }),
    Schema.isMaxLength(MAX_AUTOMATION_NAME_CHARS, {
      message: `name must be at most ${MAX_AUTOMATION_NAME_CHARS} characters`,
    }),
  ),
);

/** A local directory path (relative to the executor's cwd) or a git URL. */
export const RepoLocation = Schema.Trim.pipe(
  Schema.check(Schema.isNonEmpty({ message: "repo is required" })),
);

/** The folder holding `auto.config.ts`, relative to the repository root. */
export const AutoDir = Schema.Trim.pipe(
  Schema.check(
    Schema.isPattern(AUTO_DIR_PATTERN, {
      message: "autoDir must be a relative folder inside the repository",
    }),
  ),
);

/** Max running runs of an automation. */
export const Concurrency = Schema.Int.pipe(
  Schema.check(
    Schema.isBetween(
      { minimum: 1, maximum: MAX_CONCURRENCY },
      { message: `concurrency must be an integer from 1 to ${MAX_CONCURRENCY}` },
    ),
  ),
);

/** The executor restarts a lost run up to this many attempts. */
export const MaxAttempts = Schema.Int.pipe(
  Schema.check(
    Schema.isBetween(
      { minimum: 1, maximum: MAX_ATTEMPTS_LIMIT },
      { message: `maxAttempts must be an integer from 1 to ${MAX_ATTEMPTS_LIMIT}` },
    ),
  ),
);

/** One plain (non-secret) environment variable. */
export const EnvVar = Schema.Struct({
  key: EnvName,
  value: Schema.String,
});
export type EnvVar = typeof EnvVar.Type;

/** Selects a shared secret; `env` defaults to the secret's name. */
export const SecretBinding = Schema.Struct({
  secret: SecretName,
  env: Schema.optional(EnvName),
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
  name: AutomationName,
  repo: RepoLocation,
  /** Branch or sha to check out; null = the default branch. */
  ref: Schema.NullOr(Schema.Trim),
  autoDir: AutoDir,
  env: Schema.Array(EnvVar),
  secrets: Schema.Array(SecretBinding),
  trigger: Trigger,
  /** The webhook to notify when a run ends `failed` or `interrupted`; null = off. */
  notify: Schema.NullOr(NotificationRule),
  concurrency: Concurrency,
  maxAttempts: MaxAttempts,
  dedupe: DedupePolicy,
  /** A disabled automation records deliveries as ignored. */
  enabled: Schema.Boolean,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Automation = typeof Automation.Type;

const automationFields = {
  name: AutomationName,
  repo: RepoLocation,
  /** A blank ref means the default branch, like null. */
  ref: Schema.optional(Schema.NullOr(Schema.Trim)),
  autoDir: Schema.optional(AutoDir),
  env: Schema.optional(Schema.Array(EnvVar)),
  secrets: Schema.optional(Schema.Array(SecretBinding)),
  trigger: Schema.optional(Trigger),
  /** `null` turns notifications off; `on` defaults to `["failed", "interrupted"]`. */
  notify: Schema.optional(Schema.NullOr(NotificationRule)),
  concurrency: Schema.optional(Concurrency),
  maxAttempts: Schema.optional(MaxAttempts),
  dedupe: Schema.optional(DedupePolicy),
  enabled: Schema.optional(Schema.Boolean),
};

export const AutomationInput = Schema.Struct(automationFields);
export type AutomationInput = typeof AutomationInput.Type;

/** PATCH semantics: absent keys keep their value, arrays replace. */
export const AutomationPatch = Schema.Struct({
  ...automationFields,
  name: Schema.optional(AutomationName),
  repo: Schema.optional(RepoLocation),
});
export type AutomationPatch = typeof AutomationPatch.Type;

export const DEFAULT_DEDUPE: DedupePolicy = "active";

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
