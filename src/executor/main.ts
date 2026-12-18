/**
 * The executor worker process (`Command.Dev` under `alchemy dev`): reads its
 * settings from the environment and pulls runs from `AUTO_URL` until stopped.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as os from "node:os";
import { ExecutorClientLive } from "./client.ts";
import { RuntimesLive } from "./runtime.ts";
import { executorSettingsLayer } from "./settings.ts";
import { runWorker } from "./worker.ts";
import { WorkspacesLive } from "./workspace.ts";

const SettingsLive = executorSettingsLayer({
  hostname: os.hostname(),
  pid: process.pid,
  tmpdir: os.tmpdir(),
  cwd: process.cwd(),
  env: process.env,
});

const WorkerLive = Layer.mergeAll(ExecutorClientLive, WorkspacesLive, RuntimesLive).pipe(
  Layer.provideMerge(SettingsLive),
  Layer.provideMerge(Layer.mergeAll(FetchHttpClient.layer, BunServices.layer)),
);

BunRuntime.runMain(runWorker.pipe(Effect.scoped, Effect.provide(WorkerLive)));
