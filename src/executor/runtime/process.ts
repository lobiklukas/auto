/** `runtime: "process"`: each command is a host shell of the worker's user, in the workspace. */
import { Effect } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { ExecutorSettings } from "../settings.ts";
import { type RuntimeAdapter, type RuntimeContext, startProcess } from "./contract.ts";

export const makeProcessRuntime = Effect.gen(function* () {
  const settings = yield* ExecutorSettings;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const open = (context: RuntimeContext) =>
    Effect.succeed({
      start: (command: string) =>
        startProcess({
          command: "sh",
          args: ["-c", command],
          cwd: context.workspace.dir,
          env: context.env,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
    });

  const adapter: RuntimeAdapter = { runtime: "process", baseEnv: settings.baseEnv, open };
  return adapter;
});
