/**
 * `runtime: "sandbox"`: one Kubernetes pod per attempt under GKE Sandbox
 * (`runtimeClassName: gvisor`), started idle from the config's image, with
 * the workspace, the mirror and the state dir copied in at their host paths
 * and the setup and run commands `kubectl exec`ed into it after sourcing the
 * env file. Closing the session's scope (end, cancel, timeout or a lost
 * lease) copies `AUTO_STATE_DIR` back and deletes the run's pods.
 */
import type { SandboxConfig } from "@auto/sdk";
import { Clock, Duration, Effect, FileSystem, Path, Result, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Kubectl, text } from "../kube/cli.ts";
import { deleteRunPods, kubectlScope } from "../kube/cleanup.ts";
import {
  CONTAINER,
  envScript,
  PodObject,
  podManifest,
  podName,
  podPhase,
  STEP_SCRIPT,
  WRITE_ENV_SCRIPT,
} from "../kube/pod.ts";
import type { SandboxSettings } from "../kube/settings.ts";
import { extractEntries, parseTar } from "../kube/untar.ts";
import { FORCE_KILL_AFTER } from "../process.ts";
import { partialDirOf } from "../runDirs.ts";
import { ExecutorSettings } from "../settings.ts";
import { type RuntimeAdapter, type RuntimeContext, RuntimeError } from "./contract.ts";

/** The most of `AUTO_STATE_DIR` copied back from a pod. */
export const MAX_STATE_BYTES = 128 * 1024 * 1024;

/** How often a starting pod is read back. */
const POLL_INTERVAL = Duration.seconds(2);

/** Added to the timeout and the start timeout for the pod's own deadline: copying in, and slack. */
const DEADLINE_SLACK = Duration.minutes(30);

/** kubectl's own line after a step that exited non-zero; the exit code is reported anyway. */
const TERMINATED_LINE = /^command terminated with exit code \d+\n?$/;

const DecodedPod = Schema.fromJsonString(PodObject);

export const makeSandboxRuntime = Effect.gen(function* () {
  const settings = yield* ExecutorSettings;
  const kubectl = yield* Kubectl;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  /** Reads the pod until it runs, fails for good, or the start timeout passes. */
  const waitForPod = Effect.fn("SandboxRuntime.waitForPod")(function* (
    sandbox: SandboxSettings,
    name: string,
    log: RuntimeContext["log"],
  ) {
    const scope = kubectlScope(sandbox);
    const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(sandbox.startTimeout);
    let last = "";
    for (;;) {
      const read = yield* kubectl.run([...scope, "get", "pod", name, "--output", "json"]).pipe(
        Effect.flatMap((stdout) =>
          Schema.decodeUnknownEffect(DecodedPod)(text(stdout)).pipe(
            Effect.mapError((issue) => new RuntimeError({ message: issue.message })),
          ),
        ),
        Effect.result,
      );
      const phase = Result.isSuccess(read)
        ? podPhase(read.success)
        : { _tag: "pending" as const, message: read.failure.message };
      if (phase._tag === "running") return;
      if (phase._tag === "failed") {
        return yield* new RuntimeError({
          message: `pod ${name} could not start: ${phase.message}`,
        });
      }
      if (phase.message !== last) {
        last = phase.message;
        yield* log(`waiting for pod ${name}: ${phase.message}`);
      }
      if ((yield* Clock.currentTimeMillis) >= deadline) {
        return yield* new RuntimeError({
          message: `pod ${name} did not start within ${Duration.format(sandbox.startTimeout)}: ${phase.message}`,
        });
      }
      yield* Effect.sleep(POLL_INTERVAL);
    }
  });

  /**
   * Copies `dir`'s contents (but the `exclude`d top-level names) into the pod
   * at the same path: the host's `tar` piped into `tar -x` in the pod, which
   * makes its user the owner of every file.
   */
  const copyIn = Effect.fn("SandboxRuntime.copyIn")(function* (
    sandbox: SandboxSettings,
    name: string,
    dir: string,
    exclude: ReadonlySet<string>,
  ) {
    const entries = (yield* fs
      .readDirectory(dir)
      .pipe(
        Effect.mapError(
          (error) => new RuntimeError({ message: `could not read ${dir}: ${error.message}` }),
        ),
      ))
      .filter((entry) => !exclude.has(entry))
      .toSorted();
    if (entries.length === 0) return;
    yield* Effect.gen(function* () {
      const tar = yield* spawner.spawn(
        ChildProcess.make("tar", ["-C", dir, "-cf", "-", ...entries.map((entry) => `./${entry}`)], {
          cwd: dir,
          // macOS's tar would otherwise add `._*` files for extended attributes.
          env: { ...settings.baseEnv, COPYFILE_DISABLE: "1" },
          extendEnv: false,
          forceKillAfter: FORCE_KILL_AFTER,
        }),
      );
      const [, stderr, exitCode] = yield* Effect.all(
        [
          kubectl.run(
            [
              ...kubectlScope(sandbox),
              "exec",
              "-i",
              name,
              "-c",
              CONTAINER,
              "--",
              "tar",
              "-C",
              dir,
              "-xof",
              "-",
            ],
            { stdin: tar.stdout, timeout: sandbox.copyTimeout },
          ),
          tar.stderr.pipe(Stream.decodeText(), Stream.mkString),
          tar.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (Number(exitCode) !== 0) {
        return yield* new RuntimeError({
          message: `tar of ${dir} exited with code ${Number(exitCode)}: ${stderr.trim()}`,
        });
      }
    }).pipe(
      Effect.scoped,
      Effect.mapError((error) =>
        error._tag === "RuntimeError"
          ? error
          : new RuntimeError({
              message: `could not copy ${dir} into pod ${name}: ${error.message}`,
            }),
      ),
    );
  });

  /**
   * Copies the pod's `AUTO_STATE_DIR` back over the host's: read in full,
   * written to a fresh dir beside it, then swapped in. A copy that fails at
   * any point leaves the host's dir as it was.
   */
  const copyStateBack = Effect.fn("SandboxRuntime.copyStateBack")(function* (
    sandbox: SandboxSettings,
    name: string,
    stateDir: string,
    log: RuntimeContext["log"],
  ) {
    const archive = yield* kubectl.run(
      [
        ...kubectlScope(sandbox),
        "exec",
        name,
        "-c",
        CONTAINER,
        "--",
        "tar",
        "-C",
        stateDir,
        "-cf",
        "-",
        ".",
      ],
      { timeout: sandbox.copyTimeout, maxOutputBytes: MAX_STATE_BYTES },
    );
    const entries = parseTar(archive);
    if (Result.isFailure(entries)) return yield* new RuntimeError({ message: entries.failure });
    const partial = partialDirOf(stateDir);
    const fileError = (error: { readonly message: string }) =>
      new RuntimeError({ message: error.message });
    yield* fs.remove(partial, { recursive: true, force: true }).pipe(Effect.mapError(fileError));
    yield* fs.makeDirectory(partial, { recursive: true }).pipe(Effect.mapError(fileError));
    const skipped = yield* extractEntries(entries.success, partial).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(fileError),
      Effect.tapError(() =>
        fs.remove(partial, { recursive: true, force: true }).pipe(Effect.ignore),
      ),
    );
    yield* fs.remove(stateDir, { recursive: true, force: true }).pipe(Effect.mapError(fileError));
    yield* fs.rename(partial, stateDir).pipe(Effect.mapError(fileError));
    if (skipped > 0) {
      yield* log(
        `copied AUTO_STATE_DIR back without ${skipped} entries that are not regular files or directories`,
      );
    }
  });

  const open = Effect.fn("SandboxRuntime.open")(
    function* (config: SandboxConfig, sandbox: SandboxSettings, context: RuntimeContext) {
      const { run, workspace, stateDir } = context;
      const env = envScript(context.env);
      if (Result.isFailure(env)) return yield* new RuntimeError({ message: env.failure });
      const scope = kubectlScope(sandbox);
      const name = podName(run.id, run.attempt);
      const mounts = [
        workspace.dir,
        stateDir,
        ...(workspace.mirrorDir === null ? [] : [workspace.mirrorDir]),
      ];

      // An earlier attempt's pod (its worker lost the lease) is deleted first.
      yield* deleteRunPods(sandbox, run.id, { wait: true });
      yield* Effect.addFinalizer(() =>
        deleteRunPods(sandbox, run.id, { wait: false }).pipe(
          Effect.catch((error) =>
            Effect.logWarning(`could not delete the pods of ${run.id}: ${error.message}`),
          ),
          Effect.provideService(Kubectl, kubectl),
        ),
      );

      const manifest = podManifest({
        name,
        namespace: sandbox.namespace,
        runId: run.id,
        workerId: settings.workerId,
        image: config.image,
        runtimeClass: sandbox.runtimeClass,
        resources: config.resources,
        defaults: { cpu: sandbox.cpu, memory: sandbox.memory, disk: sandbox.disk },
        mounts,
        activeDeadline: Duration.sum(
          Duration.sum(config.timeout, sandbox.startTimeout),
          DEADLINE_SLACK,
        ),
      });
      yield* context.log(
        sandbox.runtimeClass === null
          ? `starting pod ${name} from ${config.image} without a runtime class: it is not sandboxed`
          : `starting pod ${name} from ${config.image} (runtime class ${sandbox.runtimeClass})`,
      );
      yield* kubectl.run([...scope, "create", "--filename", "-"], {
        stdin: new TextEncoder().encode(JSON.stringify(manifest)),
      });
      yield* waitForPod(sandbox, name, context.log);

      // A state root or mirrors root inside a local repo is not the workspace's to copy.
      const inWorkspace = (dir: string) => {
        const relative = path.relative(workspace.dir, dir);
        return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
          ? relative.split(path.sep)[0]
          : undefined;
      };
      const exclude = new Set(
        [settings.stateRoot, settings.mirrorsRoot].flatMap((dir) => inWorkspace(dir) ?? []),
      );
      yield* context.log(`copying the workspace into pod ${name}`);
      yield* copyIn(sandbox, name, workspace.dir, exclude);
      if (workspace.mirrorDir !== null)
        yield* copyIn(sandbox, name, workspace.mirrorDir, new Set());
      yield* copyIn(sandbox, name, stateDir, new Set());
      yield* kubectl.run(
        [...scope, "exec", "-i", name, "-c", CONTAINER, "--", "sh", "-c", WRITE_ENV_SCRIPT],
        {
          stdin: new TextEncoder().encode(env.success),
        },
      );

      // Runs before the pods are deleted (finalizers run in reverse).
      yield* Effect.addFinalizer(() =>
        copyStateBack(sandbox, name, stateDir, context.log).pipe(
          Effect.catch((error) =>
            context.log(
              `could not copy AUTO_STATE_DIR back from pod ${name}, keeping the worker's copy: ${error.message}`,
            ),
          ),
        ),
      );

      return {
        start: Effect.fn("SandboxRuntime.start")(function* (command: string) {
          const running = yield* kubectl.start([
            ...scope,
            "exec",
            name,
            "-c",
            CONTAINER,
            "--",
            "sh",
            "-c",
            STEP_SCRIPT,
            "auto-step",
            workspace.dir,
            command,
          ]);
          return {
            ...running,
            output: running.output.pipe(
              Stream.filter(
                (line) => !(line.stream === "stderr" && TERMINATED_LINE.test(line.text)),
              ),
            ),
          };
        }),
      };
    },
    Effect.provideService(Kubectl, kubectl),
  );

  return (config: SandboxConfig, sandbox: SandboxSettings): RuntimeAdapter => ({
    runtime: "sandbox",
    // The image's env (PATH, HOME) stays: the env file only adds to it.
    baseEnv: {},
    open: (context) => open(config, sandbox, context),
  });
});
