/**
 * Application operations for runs: queue one (deduplicated per the
 * automation's policy), read runs, their logs and their
 * traces, cancel, retry.
 */
import { Context, Effect, Layer } from "effect";
import {
  type Automation,
  AutomationNotFound,
  type AutomationStorageError,
  type DedupePolicy,
} from "../domain/Automation.ts";
import type { AutomationId, DeliveryId, RunId } from "../domain/Ids.ts";
import {
  DEFAULT_LOG_PAGE_LIMIT,
  DEFAULT_RUN_LIST_LIMIT,
  InvalidRunState,
  isFinished,
  type Run,
  type RunLogPage,
  RunNotFound,
  type RunStatus,
  type RunStorageError,
} from "../domain/Run.ts";
import { DEFAULT_SPAN_PAGE_LIMIT, type RunSpanPage } from "../domain/Span.ts";
import { Automations } from "./automations.ts";
import { mintRunId } from "./ids.ts";
import { type EnqueueResult, RunLogStore, RunSpanStore, RunStore } from "./stores.ts";
import { nowIso } from "./time.ts";

export type EnqueueInput = {
  readonly automation: Automation;
  readonly event: unknown;
  readonly dedupeKey: string | null;
  readonly deliveryId: DeliveryId | null;
};

export type RunListInput = {
  readonly automationId?: AutomationId | undefined;
  readonly status?: RunStatus | undefined;
  /** A `RunListLimit`; default `DEFAULT_RUN_LIST_LIMIT`. */
  readonly limit?: number | undefined;
};

export type LogPageInput = {
  /** A `LogCursor`; default 0. */
  readonly after?: number | undefined;
  /** A `LogPageLimit`; default `DEFAULT_LOG_PAGE_LIMIT`. */
  readonly limit?: number | undefined;
};

export type SpanPageInput = {
  /** A `SpanCursor`; default 0. */
  readonly after?: number | undefined;
  /** A `SpanPageLimit`; default `DEFAULT_SPAN_PAGE_LIMIT`. */
  readonly limit?: number | undefined;
};

export type RunsShape = {
  /** Fails with AutomationNotFound when the automation was deleted meanwhile. */
  readonly enqueue: (
    input: EnqueueInput,
  ) => Effect.Effect<EnqueueResult, AutomationNotFound | RunStorageError>;
  readonly list: (input: RunListInput) => Effect.Effect<ReadonlyArray<Run>, RunStorageError>;
  readonly get: (id: RunId) => Effect.Effect<Run, RunNotFound | RunStorageError>;
  readonly logs: (
    id: RunId,
    page: LogPageInput,
  ) => Effect.Effect<RunLogPage, RunNotFound | RunStorageError>;
  readonly spans: (
    id: RunId,
    page: SpanPageInput,
  ) => Effect.Effect<RunSpanPage, RunNotFound | RunStorageError>;
  /** Cancels a queued run, asks the worker of a running one to stop; a finished run is unchanged. */
  readonly cancel: (id: RunId) => Effect.Effect<Run, RunNotFound | RunStorageError>;
  /** Queues a new run with the same event, skipping dedupe. Only finished runs can be retried. */
  readonly retry: (
    id: RunId,
  ) => Effect.Effect<
    Run,
    RunNotFound | InvalidRunState | AutomationNotFound | AutomationStorageError | RunStorageError
  >;
};

export class Runs extends Context.Service<Runs, RunsShape>()("auto/Runs") {}

const DEDUPE_STATUSES: Record<DedupePolicy, ReadonlyArray<RunStatus>> = {
  none: [],
  active: ["queued", "running"],
  "active-or-succeeded": ["queued", "running", "succeeded"],
};

const make = Effect.gen(function* () {
  const store = yield* RunStore;
  const logStore = yield* RunLogStore;
  const spanStore = yield* RunSpanStore;
  const automations = yield* Automations;

  const newRun = Effect.fn("Runs.newRun")(function* (input: EnqueueInput) {
    const run: Run = {
      id: yield* mintRunId,
      automationId: input.automation.id,
      deliveryId: input.deliveryId,
      status: "queued",
      event: input.event,
      dedupeKey: input.dedupeKey,
      attempt: 0,
      maxAttempts: input.automation.maxAttempts,
      cancelRequested: false,
      workerId: null,
      leaseExpiresAt: null,
      exitCode: null,
      error: null,
      result: null,
      queuedAt: yield* nowIso,
      startedAt: null,
      finishedAt: null,
    };
    return run;
  });

  const insert = Effect.fn("Runs.insert")(function* (
    input: EnqueueInput,
    dedupeStatuses: ReadonlyArray<RunStatus>,
  ) {
    const queued = yield* store.enqueue(yield* newRun(input), dedupeStatuses);
    if (queued === undefined) return yield* new AutomationNotFound({ id: input.automation.id });
    return queued;
  });

  const enqueue = Effect.fn("Runs.enqueue")(function* (input: EnqueueInput) {
    return yield* insert(input, DEDUPE_STATUSES[input.automation.dedupe]);
  });

  const list = Effect.fn("Runs.list")(function* (input: RunListInput) {
    return yield* store.list({
      automationId: input.automationId,
      status: input.status,
      limit: input.limit ?? DEFAULT_RUN_LIST_LIMIT,
    });
  });

  const get = Effect.fn("Runs.get")(function* (id: RunId) {
    const found = yield* store.get(id);
    if (found === undefined) return yield* new RunNotFound({ id });
    return found;
  });

  const logs = Effect.fn("Runs.logs")(function* (id: RunId, page: LogPageInput) {
    const run = yield* get(id);
    const after = page.after ?? 0;
    const limit = page.limit ?? DEFAULT_LOG_PAGE_LIMIT;
    const [chunks, lastSeq] = yield* Effect.all([
      logStore.list(id, { after, limit }),
      logStore.lastSeq(id),
    ]);
    const reached = chunks.at(-1)?.seq ?? after;
    return { chunks, lastSeq, done: isFinished(run.status) && reached >= lastSeq };
  });

  const spans = Effect.fn("Runs.spans")(function* (id: RunId, page: SpanPageInput) {
    const run = yield* get(id);
    const after = page.after ?? 0;
    const limit = page.limit ?? DEFAULT_SPAN_PAGE_LIMIT;
    const [found, lastSeq] = yield* Effect.all([
      spanStore.list(id, { after, limit }),
      spanStore.lastSeq(id),
    ]);
    const reached = found.at(-1)?.seq ?? after;
    return { spans: found, lastSeq, done: isFinished(run.status) && reached >= lastSeq };
  });

  const cancel = Effect.fn("Runs.cancel")(function* (id: RunId) {
    const cancelled = yield* store.cancel({ id, finishedAt: yield* nowIso });
    if (cancelled === undefined) return yield* new RunNotFound({ id });
    return cancelled;
  });

  const retry = Effect.fn("Runs.retry")(function* (id: RunId) {
    const previous = yield* get(id);
    if (!isFinished(previous.status)) {
      return yield* new InvalidRunState({
        id,
        status: previous.status,
        message: "only a finished run can be retried",
      });
    }
    const automation = yield* automations.get(previous.automationId);
    const queued = yield* insert(
      {
        automation,
        event: previous.event,
        dedupeKey: previous.dedupeKey,
        deliveryId: previous.deliveryId,
      },
      [],
    );
    return queued.run;
  });

  return Runs.of({ enqueue, list, get, logs, spans, cancel, retry });
});

export const RunsLive = Layer.effect(Runs, make);
