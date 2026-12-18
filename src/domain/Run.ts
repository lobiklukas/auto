/** One triggered execution of an automation's workflow. */
import { Schema } from "effect";
import { AutomationId, RunId, Timestamp } from "./Ids.ts";

export const RunStatus = Schema.Literals(["running", "succeeded", "failed"]);
export type RunStatus = typeof RunStatus.Type;

export const Run = Schema.Struct({
  id: RunId,
  automationId: AutomationId,
  status: RunStatus,
  /** The JSON payload the trigger endpoint received. */
  event: Schema.Unknown,
  stdout: Schema.String,
  stderr: Schema.String,
  exitCode: Schema.NullOr(Schema.Int),
  error: Schema.NullOr(Schema.String),
  startedAt: Timestamp,
  finishedAt: Schema.NullOr(Timestamp),
});
export type Run = typeof Run.Type;

export class RunNotFound extends Schema.TaggedError<RunNotFound>()("RunNotFound", {
  id: Schema.String,
}) {}

export class RunStorageError extends Schema.TaggedError<RunStorageError>()("RunStorageError", {
  message: Schema.String,
}) {}

export type RunError = RunNotFound | RunStorageError;

/** What the executor reports for one workflow invocation. */
export const WorkflowResult = Schema.Struct({
  status: RunStatus,
  exitCode: Schema.NullOr(Schema.Int),
  stdout: Schema.String,
  stderr: Schema.String,
  error: Schema.NullOr(Schema.String),
});
export type WorkflowResult = typeof WorkflowResult.Type;
