import { Effect, Layer, Ref } from "effect";
import type { Automation } from "../../domain/Automation.ts";
import type { Run } from "../../domain/Run.ts";
import {
  byQueueOrder,
  type ClaimedRow,
  type EnqueueResult,
  type ExpiredLeases,
  LOST_AFTER_DELETE,
  LOST_WHILE_CANCELLING,
  RunStore,
} from "../stores.ts";
import { appendChunks, holdsLease, MemoryTables, type Tables } from "./tables.ts";

/**
 * The claim rule over plain values (the D1 adapter states it in SQL): FIFO
 * among queued runs, never past an automation's concurrency, at most `slots`
 * runs, each with its automation.
 */
const selectClaimable = (
  runs: ReadonlyArray<Run>,
  automations: ReadonlyMap<string, Automation>,
  slots: number,
): ReadonlyArray<ClaimedRow> => {
  const running = new Map<string, number>();
  for (const run of runs) {
    if (run.status === "running") {
      running.set(run.automationId, (running.get(run.automationId) ?? 0) + 1);
    }
  }
  const selected: ClaimedRow[] = [];
  for (const run of runs.filter((candidate) => candidate.status === "queued").sort(byQueueOrder)) {
    if (selected.length >= slots) break;
    const automation = automations.get(run.automationId);
    const active = running.get(run.automationId) ?? 0;
    if (automation === undefined || active >= automation.concurrency) continue;
    running.set(run.automationId, active + 1);
    selected.push({ run, automation });
  }
  return selected;
};

const expire = (tables: Tables, now: string): [ExpiredLeases, Tables] => {
  const runs = new Map(tables.runs);
  const requeued: Run[] = [];
  const interrupted: Run[] = [];
  const cancelled: Run[] = [];
  for (const run of tables.runs.values()) {
    if (run.status !== "running" || run.leaseExpiresAt === null || run.leaseExpiresAt >= now) {
      continue;
    }
    const released = { ...run, workerId: null, leaseExpiresAt: null };
    if (run.cancelRequested || !tables.automations.has(run.automationId)) {
      const settled: Run = {
        ...released,
        status: "cancelled",
        cancelRequested: true,
        error: run.cancelRequested ? LOST_WHILE_CANCELLING : LOST_AFTER_DELETE,
        finishedAt: now,
      };
      cancelled.push(settled);
      runs.set(run.id, settled);
    } else if (run.attempt < run.maxAttempts) {
      const settled: Run = { ...released, status: "queued" };
      requeued.push(settled);
      runs.set(run.id, settled);
    } else {
      const settled: Run = {
        ...released,
        status: "interrupted",
        error: `worker lost after ${run.attempt} of ${run.maxAttempts} attempts`,
        finishedAt: now,
      };
      interrupted.push(settled);
      runs.set(run.id, settled);
    }
  }
  return [
    { requeued, interrupted, cancelled },
    { ...tables, runs },
  ];
};

/** In-memory RunStore for tests. Every write is one `Ref.modify`, so each is atomic. */
export const memoryRunStore: Layer.Layer<RunStore, never, MemoryTables> = Layer.effect(
  RunStore,
  Effect.gen(function* () {
    const tables = yield* MemoryTables;

    const modifyRun = (id: string, change: (run: Run) => Run | undefined) =>
      Ref.modify(tables, (current): [Run | undefined, Tables] => {
        const found = current.runs.get(id);
        const changed = found === undefined ? undefined : change(found);
        return changed === undefined
          ? [undefined, current]
          : [changed, { ...current, runs: new Map(current.runs).set(id, changed) }];
      });

    return RunStore.of({
      enqueue: (run, dedupeStatuses) =>
        Ref.modify(tables, (current): [EnqueueResult | undefined, Tables] => {
          if (!current.automations.has(run.automationId)) return [undefined, current];
          const existing =
            run.dedupeKey === null
              ? undefined
              : [...current.runs.values()]
                  .sort(byQueueOrder)
                  .find(
                    (candidate) =>
                      candidate.automationId === run.automationId &&
                      candidate.dedupeKey === run.dedupeKey &&
                      dedupeStatuses.includes(candidate.status),
                  );
          return existing === undefined
            ? [
                { run, duplicate: false },
                { ...current, runs: new Map(current.runs).set(run.id, run) },
              ]
            : [{ run: existing, duplicate: true }, current];
        }),
      get: (id) => Ref.get(tables).pipe(Effect.map((current) => current.runs.get(id))),
      list: ({ automationId, status, limit }) =>
        Ref.get(tables).pipe(
          Effect.map((current) =>
            [...current.runs.values()]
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
        Ref.modify(tables, (current): [ReadonlyArray<ClaimedRow>, Tables] => {
          const runs = new Map(current.runs);
          const claimed = selectClaimable(
            [...current.runs.values()],
            current.automations,
            slots,
          ).map(({ run, automation }): ClaimedRow => {
            const started: Run = {
              ...run,
              status: "running",
              attempt: run.attempt + 1,
              workerId,
              leaseExpiresAt,
              startedAt: run.startedAt ?? now,
            };
            runs.set(run.id, started);
            return { run: started, automation };
          });
          return [claimed, { ...current, runs }];
        }),
      heartbeat: ({ leaseExpiresAt, ...lease }) =>
        modifyRun(lease.id, (run) =>
          holdsLease(run, lease) ? { ...run, leaseExpiresAt } : undefined,
        ),
      finish: ({ status, exitCode, error, finishedAt, systemLine, ...lease }) =>
        Ref.modify(tables, (current): [Run | undefined, Tables] => {
          const run = current.runs.get(lease.id);
          if (!holdsLease(run, lease)) return [undefined, current];
          const finished: Run = {
            ...run,
            status,
            exitCode,
            error,
            finishedAt,
            leaseExpiresAt: null,
          };
          const logs =
            systemLine === undefined
              ? current.logs
              : new Map(current.logs).set(
                  run.id,
                  appendChunks(current, run.id, [
                    { stream: "system", text: systemLine, at: finishedAt },
                  ]),
                );
          return [
            finished,
            { ...current, runs: new Map(current.runs).set(run.id, finished), logs },
          ];
        }),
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
      expireLeases: (now) => Ref.modify(tables, (current) => expire(current, now)),
    });
  }),
);
