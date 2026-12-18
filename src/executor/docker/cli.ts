/**
 * The docker CLI as the worker uses it: short commands run to their end
 * within a bound, and long ones (`exec`, `build`) streamed. It runs with the
 * worker's base env, so `DOCKER_HOST` and the docker config carry over.
 */
import { Context, Duration, Effect, Layer, Schema, type Scope, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { FORCE_KILL_AFTER, runToCompletion } from "../process.ts";
import { outputLines, type RunningProcess, RuntimeError } from "../runtime/contract.ts";
import { ExecutorSettings } from "../settings.ts";

export class DockerError extends Schema.TaggedError<DockerError>()("DockerError", {
  message: Schema.String,
}) {}

export type DockerCliShape = {
  /** `docker <args>` to its end; a non-zero exit fails with its stderr. Answers stdout. */
  readonly run: (
    args: ReadonlyArray<string>,
    options?: { readonly timeout?: Duration.Duration },
  ) => Effect.Effect<string, DockerError>;
  /** `docker <args>` with its output streamed; the client is killed when the scope closes. */
  readonly start: (
    args: ReadonlyArray<string>,
  ) => Effect.Effect<RunningProcess, DockerError, Scope.Scope>;
};

export class DockerCli extends Context.Service<DockerCli, DockerCliShape>()(
  "auto/executor/DockerCli",
) {}

/** `docker <subcommand>`, for messages. */
const nameOf = (args: ReadonlyArray<string>): string =>
  `docker ${args.slice(0, args[0] === "image" || args[0] === "volume" || args[0] === "network" ? 2 : 1).join(" ")}`;

export const DockerCliLive: Layer.Layer<
  DockerCli,
  never,
  ExecutorSettings | ChildProcessSpawner.ChildProcessSpawner
> = Layer.effect(
  DockerCli,
  Effect.gen(function* () {
    const settings = yield* ExecutorSettings;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const run: DockerCliShape["run"] = Effect.fn("DockerCli.run")(function* (args, options) {
      const name = nameOf(args);
      const outcome = yield* runToCompletion({
        command: "docker",
        args,
        cwd: settings.repoRoot,
        env: settings.baseEnv,
        timeout: options?.timeout ?? settings.dockerTimeout,
        onFailure: (reason) => new DockerError({ message: `${name}: ${reason}` }),
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      if (outcome.exitCode !== 0) {
        return yield* new DockerError({
          message: `${name} failed with exit code ${outcome.exitCode}: ${outcome.stderr.trim()}`,
        });
      }
      return outcome.stdout;
    });

    const start: DockerCliShape["start"] = Effect.fn("DockerCli.start")(function* (args) {
      const handle = yield* spawner
        .spawn(
          ChildProcess.make("docker", [...args], {
            cwd: settings.repoRoot,
            env: settings.baseEnv,
            extendEnv: false,
            forceKillAfter: FORCE_KILL_AFTER,
          }),
        )
        .pipe(
          Effect.mapError(
            (error) => new DockerError({ message: `${nameOf(args)}: ${error.message}` }),
          ),
        );
      const running: RunningProcess = {
        output: Stream.merge(
          outputLines(handle.stdout, "stdout"),
          outputLines(handle.stderr, "stderr"),
        ),
        exitCode: handle.exitCode.pipe(
          Effect.map(Number),
          Effect.mapError((error) => new RuntimeError({ message: error.message })),
        ),
      };
      return running;
    });

    return DockerCli.of({ run, start });
  }),
);
