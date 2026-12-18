/** `runtime: "process"`: each command is a host shell of the worker's user, in the workspace. */
import { Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { FORCE_KILL_AFTER } from "../process.ts";
import { ExecutorSettings } from "../settings.ts";
import {
  outputLines,
  type RunningProcess,
  type RuntimeAdapter,
  type RuntimeContext,
  RuntimeError,
} from "./contract.ts";

export const makeProcessRuntime = Effect.gen(function* () {
  const settings = yield* ExecutorSettings;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const open = (context: RuntimeContext) =>
    Effect.succeed({
      start: Effect.fn("ProcessRuntime.start")(function* (command: string) {
        const handle = yield* spawner
          .spawn(
            ChildProcess.make("sh", ["-c", command], {
              cwd: context.workspace.dir,
              env: context.env,
              extendEnv: false,
              forceKillAfter: FORCE_KILL_AFTER,
            }),
          )
          .pipe(
            Effect.mapError(
              (error) =>
                new RuntimeError({ message: `could not start the process: ${error.message}` }),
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
      }),
    });

  const adapter: RuntimeAdapter = { runtime: "process", baseEnv: settings.baseEnv, open };
  return adapter;
});
