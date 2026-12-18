/**
 * Application operations for runs: trigger an automation, record the run as
 * running, execute the workflow through the Executor boundary, then store the
 * outcome. A failed executor call becomes a failed run rather than a lost one.
 */
import { Clock, Context, Effect, Layer } from "effect";
import type { AutomationError } from "../domain/Automation.ts";
import { type AutomationId, RunId } from "../domain/Ids.ts";
import { type Run, RunNotFound, type RunStorageError, type WorkflowResult } from "../domain/Run.ts";
import { Executor } from "./executor.ts";
import { mintRunId } from "./ids.ts";
import { RunStore } from "./stores.ts";
import { Automations } from "./automations.ts";

export type RunsShape = {
  readonly trigger: (
    automationId: AutomationId,
    event: unknown,
  ) => Effect.Effect<Run, AutomationError | RunStorageError>;
  readonly list: (
    automationId?: AutomationId,
  ) => Effect.Effect<ReadonlyArray<Run>, RunStorageError>;
  readonly get: (id: RunId) => Effect.Effect<Run, RunNotFound | RunStorageError>;
};

export class Runs extends Context.Service<Runs, RunsShape>()("auto/Runs") {}

const make = Effect.gen(function* () {
  const runStore = yield* RunStore;
  const automations = yield* Automations;
  const executor = yield* Executor;

  const trigger = Effect.fn("Runs.trigger")(function* (automationId: AutomationId, event: unknown) {
    const automation = yield* automations.get(automationId);

    const id = yield* mintRunId;
    const startedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
    const running: Run = {
      id,
      automationId,
      status: "running",
      event,
      stdout: "",
      stderr: "",
      exitCode: null,
      error: null,
      startedAt,
      finishedAt: null,
    };
    yield* runStore.insert(running);

    const outcome = yield* Effect.result(executor.run({ runId: id, automation, event }));
    const result: WorkflowResult =
      outcome._tag === "Success"
        ? outcome.success
        : {
            status: "failed",
            exitCode: null,
            stdout: "",
            stderr: "",
            error: outcome.failure.message,
          };

    const finishedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
    const finished: Run = {
      ...running,
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
      error: result.error,
      finishedAt,
    };
    yield* runStore.update(finished);
    return finished;
  });

  const list = Effect.fn("Runs.list")(function* (automationId?: AutomationId) {
    return yield* runStore.list(automationId);
  });

  const get = Effect.fn("Runs.get")(function* (id: RunId) {
    const found = yield* runStore.get(id);
    if (found === undefined) return yield* new RunNotFound({ id });
    return found;
  });

  return Runs.of({ trigger, list, get });
});

export const RunsLive = Layer.effect(Runs, make);
