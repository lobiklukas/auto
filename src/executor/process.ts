/** Short-lived helper processes of the worker (git, the config loader), run to their end within a bound. */
import { Duration, Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export type CompletedProcess = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
};

/** A grace period for SIGTERM before the process gets SIGKILL. */
export const FORCE_KILL_AFTER = "5 seconds";

/**
 * Spawns `command` with exactly `env`, collects its output and exit code, and
 * fails with `onFailure(reason)` when it cannot start or outlives `timeout`
 * (it is killed then, so a hung helper never holds a slot).
 */
export const runToCompletion = Effect.fn("runToCompletion")(function* <E>(input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeout: Duration.Duration;
  readonly onFailure: (reason: string) => E;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const run = Effect.gen(function* () {
    const handle = yield* spawner.spawn(
      ChildProcess.make(input.command, [...input.args], {
        cwd: input.cwd,
        env: input.env,
        extendEnv: false,
        forceKillAfter: FORCE_KILL_AFTER,
      }),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
        handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
        handle.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    const completed: CompletedProcess = { stdout, stderr, exitCode: Number(exitCode) };
    return completed;
  });
  return yield* run.pipe(
    Effect.scoped,
    Effect.mapError((error) => input.onFailure(error.message)),
    Effect.timeoutOrElse({
      duration: input.timeout,
      orElse: () =>
        Effect.fail(input.onFailure(`timed out after ${Duration.format(input.timeout)}`)),
    }),
  );
});
