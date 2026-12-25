/**
 * Picks the runtime adapter a config declares: `process`, `container`, or
 * `sandbox` on a worker with sandbox settings (`AUTO_SANDBOX_NAMESPACE`).
 */
import type { AutoConfig } from "@auto/sdk";
import { Context, Effect, FileSystem, Layer, Path } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { DockerCli } from "./docker/cli.ts";
import { Kubectl } from "./kube/cli.ts";
import { makeContainerRuntime } from "./runtime/container.ts";
import { type RuntimeAdapter, RuntimeError } from "./runtime/contract.ts";
import { makeProcessRuntime } from "./runtime/process.ts";
import { makeSandboxRuntime } from "./runtime/sandbox.ts";
import { ExecutorSettings } from "./settings.ts";

export type RuntimesShape = {
  readonly forConfig: (config: AutoConfig) => Effect.Effect<RuntimeAdapter, RuntimeError>;
};

export class Runtimes extends Context.Service<Runtimes, RuntimesShape>()(
  "auto/executor/Runtimes",
) {}

export const RuntimesLive: Layer.Layer<
  Runtimes,
  never,
  | ExecutorSettings
  | DockerCli
  | Kubectl
  | FileSystem.FileSystem
  | Path.Path
  | ChildProcessSpawner.ChildProcessSpawner
> = Layer.effect(
  Runtimes,
  Effect.gen(function* () {
    const processRuntime = yield* makeProcessRuntime;
    const containerRuntime = yield* makeContainerRuntime;
    const sandboxRuntime = yield* makeSandboxRuntime;
    const { sandbox } = yield* ExecutorSettings;
    const forConfig = Effect.fn("Runtimes.forConfig")(function* (config: AutoConfig) {
      switch (config.runtime) {
        case "process":
          return processRuntime;
        case "container":
          return containerRuntime(config);
        case "sandbox":
          if (sandbox === null) {
            return yield* new RuntimeError({
              message:
                'runtime "sandbox" is not enabled on this worker: set AUTO_SANDBOX_NAMESPACE to a Kubernetes namespace (GKE Sandbox), or use "process" or "container"',
            });
          }
          return sandboxRuntime(config, sandbox);
      }
    });
    return Runtimes.of({ forConfig });
  }),
);
