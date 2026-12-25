/**
 * The kubectl CLI as the sandbox runtime uses it: short commands run to their
 * end within a bound (optionally fed stdin, which is how files and the env
 * reach a pod), and long ones (`exec` of a step) streamed. It runs with the
 * worker's base env, so `KUBECONFIG` and the cloud credentials kubectl's auth
 * plugin reads carry over. It fails with the runtime's error: it is the
 * sandbox runtime's machinery.
 */
import { Context, Duration, Effect, Layer, type PlatformError, type Scope, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { FORCE_KILL_AFTER } from "../process.ts";
import { type RunningProcess, RuntimeError, startProcess } from "../runtime/contract.ts";
import { ExecutorSettings } from "../settings.ts";

/** What a short command reads on its stdin: bytes, or a stream such as a `tar` of the workspace. */
export type KubectlInput = Uint8Array | Stream.Stream<Uint8Array, PlatformError.PlatformError>;

export type KubectlRunOptions = {
  readonly stdin?: KubectlInput;
  readonly timeout?: Duration.Duration;
  /** Fail rather than hold more stdout than this; unbounded when absent. */
  readonly maxOutputBytes?: number;
};

export type KubectlShape = {
  /** Whether the kubectl CLI is on this host at all. */
  readonly installed: Effect.Effect<boolean>;
  /** `kubectl <args>` to its end; a non-zero exit fails with its stderr. Answers stdout's bytes. */
  readonly run: (
    args: ReadonlyArray<string>,
    options?: KubectlRunOptions,
  ) => Effect.Effect<Uint8Array, RuntimeError>;
  /** `kubectl <args>` with its output streamed as lines; the client is killed when the scope closes. */
  readonly start: (
    args: ReadonlyArray<string>,
  ) => Effect.Effect<RunningProcess, RuntimeError, Scope.Scope>;
};

export class Kubectl extends Context.Service<Kubectl, KubectlShape>()("auto/executor/Kubectl") {}

const decoder = new TextDecoder();

/** stdout as text. */
export const text = (bytes: Uint8Array): string => decoder.decode(bytes);

/** `kubectl <subcommand>`, for messages. */
const nameOf = (args: ReadonlyArray<string>): string => {
  const subcommand = args.find((arg) => !arg.startsWith("-") && !arg.includes("="));
  return `kubectl ${subcommand ?? ""}`.trim();
};

const concat = (chunks: ReadonlyArray<Uint8Array>, size: number): Uint8Array => {
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};

/** Collects a byte stream, failing with `onOverflow` once it passes `max` bytes. */
const collectBytes = <E>(
  stream: Stream.Stream<Uint8Array, E>,
  max: number,
  onOverflow: () => RuntimeError,
): Effect.Effect<Uint8Array, E | RuntimeError> =>
  Stream.runFoldEffect(
    stream,
    () => ({ chunks: new Array<Uint8Array>(), size: 0 }),
    (acc, chunk) => {
      const size = acc.size + chunk.length;
      if (size > max) return Effect.fail(onOverflow());
      acc.chunks.push(chunk);
      return Effect.succeed({ chunks: acc.chunks, size });
    },
  ).pipe(Effect.map((acc) => concat(acc.chunks, acc.size)));

/** stderr past this is dropped from the failure's message. */
const STDERR_KEPT = 4096;

export const KubectlLive: Layer.Layer<
  Kubectl,
  never,
  ExecutorSettings | ChildProcessSpawner.ChildProcessSpawner
> = Layer.effect(
  Kubectl,
  Effect.gen(function* () {
    const settings = yield* ExecutorSettings;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const defaultTimeout = settings.sandbox?.kubectlTimeout ?? Duration.minutes(1);

    const run: KubectlShape["run"] = Effect.fn("Kubectl.run")(function* (args, options) {
      const name = nameOf(args);
      const timeout = options?.timeout ?? defaultTimeout;
      const stdin = options?.stdin;
      const completed = Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make("kubectl", [...args], {
            cwd: settings.repoRoot,
            env: settings.baseEnv,
            extendEnv: false,
            forceKillAfter: FORCE_KILL_AFTER,
            stdin:
              stdin === undefined
                ? "ignore"
                : stdin instanceof Uint8Array
                  ? Stream.make(stdin)
                  : stdin,
          }),
        );
        return yield* Effect.all(
          [
            collectBytes(
              handle.stdout,
              options?.maxOutputBytes ?? Number.POSITIVE_INFINITY,
              () =>
                new RuntimeError({
                  message: `${name}: more than ${options?.maxOutputBytes ?? 0} bytes of output`,
                }),
            ),
            handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        );
      }).pipe(
        Effect.scoped,
        Effect.mapError((error) =>
          error._tag === "RuntimeError"
            ? error
            : new RuntimeError({ message: `${name}: ${error.message}` }),
        ),
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              new RuntimeError({ message: `${name}: timed out after ${Duration.format(timeout)}` }),
            ),
        }),
      );
      const [stdout, stderr, exitCode] = yield* completed;
      if (Number(exitCode) !== 0) {
        return yield* new RuntimeError({
          message: `${name} failed with exit code ${Number(exitCode)}: ${stderr.trim().slice(-STDERR_KEPT)}`,
        });
      }
      return stdout;
    });

    const installed: KubectlShape["installed"] = spawner
      .spawn(
        ChildProcess.make("kubectl", ["version", "--client"], {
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
        Effect.timeoutOrElse({ duration: defaultTimeout, orElse: () => Effect.succeed(true) }),
      );

    const start: KubectlShape["start"] = (args) =>
      startProcess({
        command: "kubectl",
        args,
        cwd: settings.repoRoot,
        env: settings.baseEnv,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

    return Kubectl.of({ installed, run, start });
  }),
);
