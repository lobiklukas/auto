/**
 * The docker CLI as the worker uses it: short commands run to their end
 * within a bound, and long ones (`exec`, `build`) streamed. It runs with the
 * worker's base env, so `DOCKER_HOST` and the docker config carry over. It
 * fails with the runtime's error: it is the container runtime's machinery.
 */
import { Context, type Duration, Effect, Layer, type Scope } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { runToCompletion } from "../process.ts";
import { type RunningProcess, RuntimeError, startProcess } from "../runtime/contract.ts";
import { ExecutorSettings } from "../settings.ts";

export type DockerCliShape = {
  /** Whether the docker CLI is on this host at all (a daemon that does not answer still counts). */
  readonly installed: Effect.Effect<boolean>;
  /** `docker <args>` to its end; a non-zero exit fails with its stderr. Answers stdout. */
  readonly run: (
    args: ReadonlyArray<string>,
    options?: { readonly timeout?: Duration.Duration },
  ) => Effect.Effect<string, RuntimeError>;
  /** `docker <args>` with its output streamed; the client is killed when the scope closes. */
  readonly start: (
    args: ReadonlyArray<string>,
  ) => Effect.Effect<RunningProcess, RuntimeError, Scope.Scope>;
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
        onFailure: (reason) => new RuntimeError({ message: `${name}: ${reason}` }),
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      if (outcome.exitCode !== 0) {
        return yield* new RuntimeError({
          message: `${name} failed with exit code ${outcome.exitCode}: ${outcome.stderr.trim()}`,
        });
      }
      return outcome.stdout;
    });

    const installed: DockerCliShape["installed"] = spawner
      .spawn(
        ChildProcess.make("docker", ["--version"], {
          cwd: settings.repoRoot,
          env: settings.baseEnv,
          extendEnv: false,
        }),
      )
      .pipe(
        Effect.flatMap((handle) => handle.exitCode),
        Effect.scoped,
        Effect.as(true),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
        Effect.orElseSucceed(() => true),
        Effect.timeoutOrElse({
          duration: settings.dockerTimeout,
          orElse: () => Effect.succeed(true),
        }),
      );

    const start: DockerCliShape["start"] = (args) =>
      startProcess({ command: "docker", args, cwd: settings.repoRoot, env: settings.baseEnv }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );

    return DockerCli.of({ installed, run, start });
  }),
);
