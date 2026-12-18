/**
 * The runtime seam: how a workflow command runs. Only the host-process runtime
 * (`runtime: "process"`) exists; `container` and `sandbox` fail clearly until
 * their adapters are added here.
 */
import type { AutoConfig, Runtime } from "@auto/sdk";
import { Context, Effect, Layer, Schema, type Scope, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { LogStream } from "../domain/Run.ts";

export class RuntimeError extends Schema.TaggedError<RuntimeError>()("RuntimeError", {
  message: Schema.String,
}) {}

export type ProcessSpec = {
  readonly command: string;
  readonly cwd: string;
  /** The complete environment; nothing is inherited. */
  readonly env: Readonly<Record<string, string>>;
};

export type OutputLine = {
  readonly stream: Extract<LogStream, "stdout" | "stderr">;
  readonly text: string;
};

export type RunningProcess = {
  /** stdout and stderr as lines (each ending in a newline), interleaved as they arrive. */
  readonly output: Stream.Stream<OutputLine, RuntimeError>;
  readonly exitCode: Effect.Effect<number, RuntimeError>;
};

export type RuntimeAdapter = {
  readonly runtime: Runtime;
  /** The process stops (its whole process group) when the scope closes. */
  readonly start: (spec: ProcessSpec) => Effect.Effect<RunningProcess, RuntimeError, Scope.Scope>;
};

export type RuntimesShape = {
  readonly forConfig: (config: AutoConfig) => Effect.Effect<RuntimeAdapter, RuntimeError>;
};

export class Runtimes extends Context.Service<Runtimes, RuntimesShape>()(
  "auto/executor/Runtimes",
) {}

/** A grace period for SIGTERM before the process group gets SIGKILL. */
const FORCE_KILL_AFTER = "5 seconds";

const lines = (
  stream: Stream.Stream<Uint8Array, unknown>,
  name: OutputLine["stream"],
): Stream.Stream<OutputLine, RuntimeError> =>
  stream.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map((text): OutputLine => ({ stream: name, text: `${text}\n` })),
    Stream.mapError((error) => new RuntimeError({ message: `output: ${String(error)}` })),
  );

const makeProcessRuntime = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const adapter: RuntimeAdapter = {
    runtime: "process",
    start: (spec) =>
      spawner
        .spawn(
          ChildProcess.make("sh", ["-c", spec.command], {
            cwd: spec.cwd,
            env: spec.env,
            extendEnv: false,
            forceKillAfter: FORCE_KILL_AFTER,
          }),
        )
        .pipe(
          Effect.mapError(
            (error) =>
              new RuntimeError({ message: `could not start the process: ${error.message}` }),
          ),
          Effect.map((handle) => ({
            output: Stream.merge(lines(handle.stdout, "stdout"), lines(handle.stderr, "stderr")),
            exitCode: handle.exitCode.pipe(
              Effect.map(Number),
              Effect.mapError((error) => new RuntimeError({ message: error.message })),
            ),
          })),
        ),
  };
  return adapter;
});

export const RuntimesLive: Layer.Layer<Runtimes, never, ChildProcessSpawner.ChildProcessSpawner> =
  Layer.effect(
    Runtimes,
    Effect.gen(function* () {
      const processRuntime = yield* makeProcessRuntime;
      return Runtimes.of({
        forConfig: (config) =>
          config.runtime === "process"
            ? Effect.succeed(processRuntime)
            : Effect.fail(
                new RuntimeError({
                  message: `runtime "${config.runtime}" is not supported by this executor yet; use "process"`,
                }),
              ),
      });
    }),
  );
