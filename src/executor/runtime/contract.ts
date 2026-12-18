/**
 * The runtime seam: where a run's commands execute. A runtime opens a
 * session for one attempt (a host shell, or one container) and starts the
 * setup and run commands in it; closing the session's scope stops everything
 * it started.
 */
import type { AutoConfig, Runtime } from "@auto/sdk";
import { Effect, Schema, type Scope, Stream } from "effect";
import type { Automation } from "../../domain/Automation.ts";
import type { LogStream, Run } from "../../domain/Run.ts";
import type { Workspace } from "../workspace.ts";

export class RuntimeError extends Schema.TaggedError<RuntimeError>()("RuntimeError", {
  message: Schema.String,
}) {}

export type OutputLine = {
  readonly stream: Extract<LogStream, "stdout" | "stderr">;
  readonly text: string;
};

export type RunningProcess = {
  /** stdout and stderr as lines (each ending in a newline), interleaved as they arrive. */
  readonly output: Stream.Stream<OutputLine, RuntimeError>;
  readonly exitCode: Effect.Effect<number, RuntimeError>;
};

export type RuntimeContext = {
  readonly run: Run;
  readonly automation: Automation;
  readonly config: AutoConfig;
  readonly workspace: Workspace;
  readonly stateDir: string;
  /** The complete env of the workflow's commands; nothing else is inherited. */
  readonly env: Readonly<Record<string, string>>;
  /** A `system` log line for the run. */
  readonly log: (line: string) => Effect.Effect<void>;
};

export type RunSession = {
  /** Starts a shell command in the workspace; it stops when the scope closes. */
  readonly start: (command: string) => Effect.Effect<RunningProcess, RuntimeError, Scope.Scope>;
};

export type RuntimeAdapter = {
  readonly runtime: Runtime;
  /** What a workflow's env starts from, before the plain env, the secrets and `AUTO_*`. */
  readonly baseEnv: Readonly<Record<string, string>>;
  /** Readies the attempt's session; what it made is removed when the scope closes. */
  readonly open: (context: RuntimeContext) => Effect.Effect<RunSession, RuntimeError, Scope.Scope>;
};

/** A child process's byte stream as output lines of `name`. */
export const outputLines = (
  stream: Stream.Stream<Uint8Array, unknown>,
  name: OutputLine["stream"],
): Stream.Stream<OutputLine, RuntimeError> =>
  stream.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map((text): OutputLine => ({ stream: name, text: `${text}\n` })),
    Stream.mapError((error) => new RuntimeError({ message: `output: ${String(error)}` })),
  );
