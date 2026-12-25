/**
 * The executor worker process (`Command.Dev` under `alchemy dev`): reads its
 * settings from the environment and pulls runs from `AUTO_URL` until stopped.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as os from "node:os";
import { ExecutorClientLive } from "./client.ts";
import { DockerCliLive } from "./docker/cli.ts";
import { KubectlLive } from "./kube/cli.ts";
import { MirrorsLive } from "./mirrors.ts";
import { RuntimesLive } from "./runtimes.ts";
import { executorSettingsLayer, workerSettingsLayer } from "./settings.ts";
import { runWorker } from "./worker.ts";
import { WorkspacesLive } from "./workspace.ts";

const SettingsLive = Layer.merge(
  executorSettingsLayer({
    hostname: os.hostname(),
    pid: process.pid,
    cwd: process.cwd(),
    uid: process.getuid?.(),
    gid: process.getgid?.(),
    env: process.env,
  }),
  workerSettingsLayer,
);

const WorkerLive = Layer.mergeAll(ExecutorClientLive, WorkspacesLive, RuntimesLive).pipe(
  Layer.provideMerge(Layer.mergeAll(MirrorsLive, DockerCliLive, KubectlLive)),
  Layer.provideMerge(SettingsLive),
  Layer.provideMerge(Layer.mergeAll(FetchHttpClient.layer, BunServices.layer)),
);

BunRuntime.runMain(runWorker.pipe(Effect.scoped, Effect.provide(WorkerLive)));
