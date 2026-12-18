/**
 * Layer wiring shared by the Worker platform and the portable tests: the
 * Automations and Runs services over a chosen infrastructure (stores + executor).
 */
import type { Layer } from "effect";
import * as LayerMod from "effect/Layer";
import { Automations, AutomationsLive } from "./automations.ts";
import { Executor } from "./executor.ts";
import { Runs, RunsLive } from "./runs.ts";
import {
  type AutomationStore,
  memoryAutomationStore,
  memoryRunStore,
  type RunStore,
} from "./stores.ts";

export type Infrastructure = AutomationStore | RunStore | Executor;

/** Automations and Runs over any infrastructure layer, wired once per build. */
export const appLive = <R>(
  infrastructure: Layer.Layer<Infrastructure, never, R>,
): Layer.Layer<Automations | Runs, never, R> =>
  LayerMod.mergeAll(AutomationsLive, RunsLive.pipe(LayerMod.provide(AutomationsLive))).pipe(
    LayerMod.provide(infrastructure),
  );

/** In-memory stores plus the chosen executor layer, for portable tests. */
export const memoryInfrastructure = (
  executor: Layer.Layer<Executor>,
): Layer.Layer<Infrastructure> =>
  LayerMod.mergeAll(memoryAutomationStore(), memoryRunStore(), executor);
