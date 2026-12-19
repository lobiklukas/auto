/**
 * One queued execution of an automation's workflow, and its log chunks.
 *
 * queued ─claim─▶ running ─finish─▶ succeeded | failed | cancelled. A running
 * run whose lease expires goes back to queued (resume, attempt kept) while
 * attempt < maxAttempts, else to interrupted. Cancelling a queued run cancels
 * it at once; cancelling a running one asks its worker to stop.
 */
import { Schema } from "effect";
import { AutomationId, DeliveryId, RunId, Timestamp } from "./Ids.ts";

export const RunStatus = Schema.Literals([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
]);
export type RunStatus = typeof RunStatus.Type;

export const FinishStatus = Schema.Literals(["succeeded", "failed", "cancelled"]);
export type FinishStatus = typeof FinishStatus.Type;

export const isFinished = (status: RunStatus): boolean =>
  status !== "queued" && status !== "running";

/** The largest `$AUTO_STATE_DIR/result.json` the executor reads; a bigger one is ignored. */
export const MAX_RUN_RESULT_BYTES = 32 * 1024;

export const Run = Schema.Struct({
  id: RunId,
  automationId: AutomationId,
  deliveryId: Schema.NullOr(DeliveryId),
  status: RunStatus,
  /** The normalized event handed to the workflow as `AUTO_EVENT`. */
  event: Schema.Unknown,
  dedupeKey: Schema.NullOr(Schema.String),
  /** 0 while first queued, 1 on the first claim, +1 on each re-claim after a lost lease. */
  attempt: Schema.Int,
  maxAttempts: Schema.Int,
  cancelRequested: Schema.Boolean,
  workerId: Schema.NullOr(Schema.String),
  leaseExpiresAt: Schema.NullOr(Timestamp),
  exitCode: Schema.NullOr(Schema.Int),
  error: Schema.NullOr(Schema.String),
  /** The JSON the workflow wrote to `$AUTO_STATE_DIR/result.json` (secret values masked), or null. */
  result: Schema.NullOr(Schema.Unknown),
  queuedAt: Timestamp,
  startedAt: Schema.NullOr(Timestamp),
  finishedAt: Schema.NullOr(Timestamp),
});
export type Run = typeof Run.Type;

/** `system` chunks are the executor's and the server's own lines (checkout, setup, restarts). */
export const LogStream = Schema.Literals(["stdout", "stderr", "system"]);
export type LogStream = typeof LogStream.Type;

export const RunLogChunk = Schema.Struct({
  runId: RunId,
  seq: Schema.Int,
  stream: LogStream,
  text: Schema.String,
  at: Timestamp,
});
export type RunLogChunk = typeof RunLogChunk.Type;

export const RunLogPage = Schema.Struct({
  chunks: Schema.Array(RunLogChunk),
  lastSeq: Schema.Int,
  /** The run is finished and this page reaches its last chunk. */
  done: Schema.Boolean,
});
export type RunLogPage = typeof RunLogPage.Type;

export const DEFAULT_RUN_LIST_LIMIT = 50;
export const MAX_RUN_LIST_LIMIT = 500;
export const DEFAULT_LOG_PAGE_LIMIT = 500;
export const MAX_LOG_PAGE_LIMIT = 2000;

/** How many runs one list returns. */
export const RunListLimit = Schema.Int.pipe(
  Schema.check(Schema.isBetween({ minimum: 1, maximum: MAX_RUN_LIST_LIMIT })),
);

/** How many log chunks one page returns. */
export const LogPageLimit = Schema.Int.pipe(
  Schema.check(Schema.isBetween({ minimum: 1, maximum: MAX_LOG_PAGE_LIMIT })),
);

/** The last log chunk already read; a page starts after it (0 = from the start). */
export const LogCursor = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

export class RunNotFound extends Schema.TaggedError<RunNotFound>()("RunNotFound", {
  id: Schema.String,
}) {}

/** The run is not in a state that allows the operation (e.g. retrying a queued run). */
export class InvalidRunState extends Schema.TaggedError<InvalidRunState>()("InvalidRunState", {
  id: Schema.String,
  status: RunStatus,
  message: Schema.String,
}) {}

/**
 * The run is not running under this lease (worker and attempt): it expired, the
 * run was re-claimed (by another worker or as a new attempt), or it is finished.
 */
export class LeaseLost extends Schema.TaggedError<LeaseLost>()("LeaseLost", {
  id: Schema.String,
  workerId: Schema.String,
  attempt: Schema.Int,
}) {}

export class RunStorageError extends Schema.TaggedError<RunStorageError>()("RunStorageError", {
  message: Schema.String,
}) {}
