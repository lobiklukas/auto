/**
 * An automation: a link to a repository (or local folder), the `.auto` folder
 * inside it, and the environment variables injected into its workflow. The
 * workflow itself is defined by `.auto/auto.config.ts`.
 */
import { Schema } from "effect";
import { AutomationId, Timestamp } from "./Ids.ts";

/** One environment variable the operator defines in the UI. */
export const EnvVar = Schema.Struct({
  key: Schema.String,
  value: Schema.String,
});
export type EnvVar = typeof EnvVar.Type;

/** What the UI sends to create an automation. */
export const AutomationInput = Schema.Struct({
  name: Schema.String,
  /** A local directory path or a git URL. */
  repo: Schema.String,
  /** Folder holding `auto.config.ts`; defaults to `.auto`. */
  autoDir: Schema.optional(Schema.String),
  env: Schema.optional(Schema.Array(EnvVar)),
});
export type AutomationInput = typeof AutomationInput.Type;

export const Automation = Schema.Struct({
  id: AutomationId,
  name: Schema.String,
  repo: Schema.String,
  autoDir: Schema.String,
  env: Schema.Array(EnvVar),
  createdAt: Timestamp,
});
export type Automation = typeof Automation.Type;

export const DEFAULT_AUTO_DIR = ".auto";

/** Validation limits shared by the core services and the UI form. */
export const MAX_AUTOMATION_NAME_CHARS = 120;
export const AUTO_DIR_PATTERN = /^(?!\/)(?!.*\.\.).+$/;

export class InvalidAutomation extends Schema.TaggedError<InvalidAutomation>()(
  "InvalidAutomation",
  {
    message: Schema.String,
  },
) {}

export class AutomationNotFound extends Schema.TaggedError<AutomationNotFound>()(
  "AutomationNotFound",
  {
    id: Schema.String,
  },
) {}

export class AutomationStorageError extends Schema.TaggedError<AutomationStorageError>()(
  "AutomationStorageError",
  { message: Schema.String },
) {}

export type AutomationError = InvalidAutomation | AutomationNotFound | AutomationStorageError;
