/**
 * The CLI's exit codes (one meaning in every command) and the failures that
 * map onto them. `failureOf` turns any error a command fails with into the
 * `{ error, code }` it prints and the code it exits with.
 */
import { Schema } from "effect";
import { AutoClientError } from "../client/AutoClient.ts";
import { type Run, RunStatus } from "../domain/Run.ts";

export const ExitCode = {
  /** Done; for `run` and `runs wait`, the run succeeded. */
  ok: 0,
  /** The operation failed: the server refused it (409, 5xx), a run failed, a config is invalid. */
  failed: 1,
  /** Bad usage: an unknown command or flag, a missing argument, input that does not decode, a 400. */
  usage: 2,
  /** The automation, run, delivery or secret does not exist. */
  notFound: 3,
  /** No server is configured, or it answered 401 (admin token, or a hook's verification). */
  unauthorized: 4,
  /** The run was cancelled or interrupted. */
  cancelled: 5,
  /** The server could not be reached, did not answer in time, or its answer did not decode. */
  unreachable: 6,
} as const;
export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

/** Input the user gave (a flag, a file, stdin, the config file) is invalid. */
export class InvalidInput extends Schema.TaggedError<InvalidInput>()("InvalidInput", {
  message: Schema.String,
}) {}

/** No server URL from `AUTO_URL` or the profile. */
export class NotLoggedIn extends Schema.TaggedError<NotLoggedIn>()("NotLoggedIn", {
  message: Schema.String,
}) {}

/** A name the CLI looked up (an automation or a secret) does not exist. */
export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  message: Schema.String,
}) {}

/** `auto dev` could not watch the repository for changes. */
export class WatchFailed extends Schema.TaggedError<WatchFailed>()("WatchFailed", {
  message: Schema.String,
}) {}

/** A run (on the server or local) finished other than `succeeded`. */
export class RunNotSucceeded extends Schema.TaggedError<RunNotSucceeded>()("RunNotSucceeded", {
  message: Schema.String,
  status: RunStatus,
}) {}

export const runNotSucceeded = (
  run: Pick<Run, "status" | "error"> & { readonly id: string },
): RunNotSucceeded =>
  new RunNotSucceeded({
    message: `run ${run.id} ${run.status}${run.error === null ? "" : `: ${run.error}`}`,
    status: run.status,
  });

export type Failure = {
  readonly code: string;
  readonly error: string;
  readonly exitCode: ExitCode;
};

const clientExitCode = (error: AutoClientError): ExitCode => {
  const { status } = error;
  if (status === 400 || error.code === "InvalidRequest") return ExitCode.usage;
  if (status === null) return ExitCode.unreachable;
  if (status === 401) return ExitCode.unauthorized;
  if (status === 404) return ExitCode.notFound;
  return ExitCode.failed;
};

/** Any other tagged error (config, workspace, file system) is the operation failing: exit 1. */
const exitCodeOf = (error: object): ExitCode => {
  if (error instanceof AutoClientError) return clientExitCode(error);
  if (error instanceof RunNotSucceeded) {
    return error.status === "cancelled" || error.status === "interrupted"
      ? ExitCode.cancelled
      : ExitCode.failed;
  }
  if (error instanceof InvalidInput) return ExitCode.usage;
  if (error instanceof NotLoggedIn) return ExitCode.unauthorized;
  if (error instanceof NotFound) return ExitCode.notFound;
  return ExitCode.failed;
};

/** A client error keeps the server's (or the client's) code; any other is named by its tag. */
export const failureOf = (error: { readonly _tag: string; readonly message: string }): Failure => ({
  code: error instanceof AutoClientError ? error.code : error._tag,
  error: error.message,
  exitCode: exitCodeOf(error),
});
