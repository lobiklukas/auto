/**
 * The executor worker process (`Command.Dev` under `alchemy dev`): reads its
 * settings from the environment and pulls runs from `AUTO_URL` until stopped.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Config, Duration, Effect, Layer, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as os from "node:os";
import * as path from "node:path";
import { ExecutorClientLive } from "./client.ts";
import { RuntimesLive } from "./runtime.ts";
import { MAX_CLAIM_SLOTS } from "../domain/Executor.ts";
import { ExecutorSettings, PORTS_PER_SLOT } from "./settings.ts";
import { runWorker } from "./worker.ts";
import { WorkspacesLive } from "./workspace.ts";

/** The worker's own env minus its `AUTO_*` settings, so tokens never reach a workflow. */
const baseEnv = (): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("AUTO_")) env[key] = value;
  }
  return env;
};

const intBetween = (minimum: number, maximum: number) =>
  Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum, maximum })));

const SettingsLive = Layer.effect(
  ExecutorSettings,
  Effect.gen(function* () {
    const settings = yield* Config.all({
      apiUrl: Config.String("AUTO_URL"),
      executorToken: Config.option(Config.Redacted("AUTO_EXECUTOR_TOKEN")),
      workerId: Config.String("AUTO_WORKER_ID").pipe(
        Config.withDefault(`${os.hostname()}-${process.pid}`),
      ),
      slots: Config.schema(intBetween(1, MAX_CLAIM_SLOTS), "AUTO_WORKER_SLOTS").pipe(
        Config.withDefault(2),
      ),
      stateRoot: Config.String("AUTO_STATE_ROOT").pipe(Config.withDefault(".auto-state")),
      workRoot: Config.String("AUTO_WORK_ROOT").pipe(
        Config.withDefault(path.join(os.tmpdir(), "auto-work")),
      ),
      // Every slot's block of ports stays within 1..65535, whatever the slot count.
      portRangeStart: Config.schema(
        intBetween(1, 65_536 - MAX_CLAIM_SLOTS * PORTS_PER_SLOT),
        "AUTO_PORT_RANGE_START",
      ).pipe(Config.withDefault(20_000)),
      pollInterval: Config.Duration("AUTO_POLL_INTERVAL").pipe(
        Config.withDefault(Duration.seconds(1)),
      ),
    });
    return ExecutorSettings.of({
      ...settings,
      stateRoot: path.resolve(settings.stateRoot),
      workRoot: path.resolve(settings.workRoot),
      repoRoot: process.cwd(),
      logFlushInterval: Duration.millis(500),
      requestTimeout: Duration.seconds(10),
      gitTimeout: Duration.minutes(10),
      configTimeout: Duration.minutes(1),
      baseEnv: baseEnv(),
    });
  }),
);

const WorkerLive = Layer.mergeAll(ExecutorClientLive, WorkspacesLive, RuntimesLive).pipe(
  Layer.provideMerge(SettingsLive),
  Layer.provideMerge(Layer.mergeAll(FetchHttpClient.layer, BunServices.layer)),
);

BunRuntime.runMain(runWorker.pipe(Effect.scoped, Effect.provide(WorkerLive)));
