import { Effect, Layer, Ref } from "effect";
import { type Run, RunStorageError } from "../../domain/Run.ts";
import {
  AutomationStore,
  byQueueOrder,
  type EnqueueResult,
  type ExpiredLeases,
  RunStore,
} from "../stores.ts";

/**
 * The claim rule over plain values (the D1 adapter states it in SQL): FIFO
 * among queued runs, never past an automation's concurrency, at most `slots`
 * runs. Runs of an unknown (deleted) automation are never claimable.
 */
const selectClaimable = (
  runs: ReadonlyArray<Run>,
  concurrencyOf: ReadonlyMap<string, number>,
  slots: number,
): ReadonlyArray<Run> => {
  const running = new Map<string, number>();
  for (const run of runs) {
    if (run.status === "running") {
      running.set(run.automationId, (running.get(run.automationId) ?? 0) + 1);
    }
  }
  const selected: Run[] = [];
  for (const run of runs.filter((candidate) => candidate.status === "queued").sort(byQueueOrder)) {
    if (selected.length >= slots) break;
    const limit = concurrencyOf.get(run.automationId);
    const active = running.get(run.automationId) ?? 0;
    if (limit === undefined || active >= limit) continue;
    running.set(run.automationId, active + 1);
    selected.push(run);
  }
  return selected;
};

const expire = (runs: ReadonlyMap<string, Run>, now: string): [ExpiredLeases, Map<string, Run>] => {
  const next = new Map(runs);
  const requeued: Run[] = [];
  const interrupted: Run[] = [];
  const cancelled: Run[] = [];
  for (const run of runs.values()) {
    if (run.status !== "running" || run.leaseExpiresAt === null || run.leaseExpiresAt >= now) {
      continue;
    }
    const released = { ...run, workerId: null, leaseExpiresAt: null };
    if (run.cancelRequested) {
      const settled: Run = { ...released, status: "cancelled", finishedAt: now };
      cancelled.push(settled);
      next.set(run.id, settled);
    } else if (run.attempt < run.maxAttempts) {
      const settled: Run = { ...released, status: "queued" };
      requeued.push(settled);
      next.set(run.id, settled);
    } else {
      const settled: Run = {
        ...released,
        status: "interrupted",
        error: `worker lost after ${run.attempt} of ${run.maxAttempts} attempts`,
        finishedAt: now,
      };
      interrupted.push(settled);
      next.set(run.id, settled);
    }
  }
  return [{ requeued, interrupted, cancelled }, next];
};

/** In-memory RunStore for tests. Every write is one `Ref.modify`, so each is atomic. */
export const memoryRunStore: Layer.Layer<RunStore, never, AutomationStore> = Layer.effect(
  RunStore,
  Effect.gen(function* () {
    const automations = yield* AutomationStore;
    const rows = yield* Ref.make(new Map<string, Run>());
    const automationsById = automations.list().pipe(
      Effect.map((list) => new Map(list.map((automation) => [automation.id, automation]))),
      Effect.mapError((error) => new RunStorageError({ message: error.message })),
    );

    const modifyRun = (id: string, change: (run: Run) => Run | undefined) =>
      Ref.modify(rows, (map): [Run | undefined, Map<string, Run>] => {
        const current = map.get(id);
        const changed = current === undefined ? undefined : change(current);
        return changed === undefined ? [undefined, map] : [changed, new Map(map).set(id, changed)];
      });

    return RunStore.of({
      enqueue: (run, dedupeStatuses) =>
        Ref.modify(rows, (map): [EnqueueResult, Map<string, Run>] => {
          const existing =
            run.dedupeKey === null
              ? undefined
              : [...map.values()]
                  .sort(byQueueOrder)
                  .find(
                    (candidate) =>
                      candidate.automationId === run.automationId &&
                      candidate.dedupeKey === run.dedupeKey &&
                      dedupeStatuses.includes(candidate.status),
                  );
          return existing === undefined
            ? [{ run, duplicate: false }, new Map(map).set(run.id, run)]
            : [{ run: existing, duplicate: true }, map];
        }),
      get: (id) => Ref.get(rows).pipe(Effect.map((map) => map.get(id))),
      list: ({ automationId, status, limit }) =>
        Ref.get(rows).pipe(
          Effect.map((map) =>
            [...map.values()]
              .filter(
                (run) =>
                  (automationId === undefined || run.automationId === automationId) &&
                  (status === undefined || run.status === status),
              )
              .sort((a, b) => byQueueOrder(b, a))
              .slice(0, limit),
          ),
        ),
      claim: ({ workerId, slots, now, leaseExpiresAt }) =>
        automationsById.pipe(
          Effect.flatMap((known) => {
            const concurrencyOf = new Map(
              [...known.values()].map((automation) => [automation.id, automation.concurrency]),
            );
            return Ref.modify(rows, (map) => {
              const claimed = selectClaimable([...map.values()], concurrencyOf, slots).map(
                (run): Run => ({
                  ...run,
                  status: "running",
                  attempt: run.attempt + 1,
                  workerId,
                  leaseExpiresAt,
                  startedAt: run.startedAt ?? now,
                }),
              );
              const next = new Map(map);
              for (const run of claimed) next.set(run.id, run);
              return [claimed, next];
            });
          }),
        ),
      heartbeat: ({ id, workerId, leaseExpiresAt }) =>
        modifyRun(id, (run) =>
          run.status === "running" && run.workerId === workerId
            ? { ...run, leaseExpiresAt }
            : undefined,
        ),
      finish: ({ id, workerId, status, exitCode, error, finishedAt }) =>
        modifyRun(id, (run) =>
          run.status === "running" && run.workerId === workerId
            ? { ...run, status, exitCode, error, finishedAt, leaseExpiresAt: null }
            : undefined,
        ),
      cancel: ({ id, finishedAt }) =>
        modifyRun(id, (run) => {
          switch (run.status) {
            case "queued":
              return { ...run, status: "cancelled", cancelRequested: true, finishedAt };
            case "running":
              return { ...run, cancelRequested: true };
            default:
              return run;
          }
        }),
      cancelOrphaned: (finishedAt) =>
        automationsById.pipe(
          Effect.flatMap((known) =>
            Ref.modify(rows, (map): [Run[], Map<string, Run>] => {
              const cancelled = [...map.values()]
                .filter((run) => run.status === "queued" && !known.has(run.automationId))
                .sort(byQueueOrder)
                .map((run): Run => ({
                  ...run,
                  status: "cancelled",
                  cancelRequested: true,
                  finishedAt,
                }));
              const next = new Map(map);
              for (const run of cancelled) next.set(run.id, run);
              return [cancelled, next];
            }),
          ),
        ),
      expireLeases: (now) => Ref.modify(rows, (map) => expire(map, now)),
    });
  }),
);
