/**
 * Storage contracts. Memory adapters live in `./memory/`; the platform provides
 * durable ones, and `runStoreContract` (`./testing.ts`) holds every RunStore to
 * the same behavior. `RunStore.claim`, `enqueue`, `cancel`, `cancelOrphaned` and
 * `expireLeases` are store operations because each must be atomic (one SQL
 * statement or batch).
 */
import { Context, type Effect, Schema } from "effect";
import type { Automation, AutomationStorageError } from "../domain/Automation.ts";
import type { Delivery, DeliveryStatus, DeliveryStorageError } from "../domain/Delivery.ts";
import {
  type AutomationId,
  type DeliveryId,
  type RunId,
  SecretId,
  Timestamp,
} from "../domain/Ids.ts";
import type {
  FinishStatus,
  LogStream,
  Run,
  RunLogChunk,
  RunStatus,
  RunStorageError,
} from "../domain/Run.ts";
import { SecretName, type SecretStorageError } from "../domain/Secret.ts";

export type AutomationStoreShape = {
  readonly insert: (automation: Automation) => Effect.Effect<void, AutomationStorageError>;
  readonly update: (automation: Automation) => Effect.Effect<void, AutomationStorageError>;
  /** Newest first. */
  readonly list: () => Effect.Effect<ReadonlyArray<Automation>, AutomationStorageError>;
  readonly get: (id: AutomationId) => Effect.Effect<Automation | undefined, AutomationStorageError>;
  readonly remove: (id: AutomationId) => Effect.Effect<void, AutomationStorageError>;
};

export class AutomationStore extends Context.Service<AutomationStore, AutomationStoreShape>()(
  "auto/AutomationStore",
) {}

/** A secret as stored: the value only as AES-GCM ciphertext and its IV (both base64). */
export const StoredSecret = Schema.Struct({
  id: SecretId,
  name: SecretName,
  description: Schema.String,
  ciphertext: Schema.String,
  iv: Schema.String,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  lastUsedAt: Schema.NullOr(Timestamp),
});
export type StoredSecret = typeof StoredSecret.Type;

export type SecretStoreShape = {
  /** `false` when the name is taken (the name is unique). */
  readonly insert: (secret: StoredSecret) => Effect.Effect<boolean, SecretStorageError>;
  readonly update: (secret: StoredSecret) => Effect.Effect<void, SecretStorageError>;
  /** Sorted by name. */
  readonly list: () => Effect.Effect<ReadonlyArray<StoredSecret>, SecretStorageError>;
  readonly get: (id: SecretId) => Effect.Effect<StoredSecret | undefined, SecretStorageError>;
  readonly getByNames: (
    names: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<StoredSecret>, SecretStorageError>;
  readonly remove: (id: SecretId) => Effect.Effect<void, SecretStorageError>;
  readonly markUsed: (
    names: ReadonlyArray<string>,
    at: string,
  ) => Effect.Effect<void, SecretStorageError>;
};

export class SecretStore extends Context.Service<SecretStore, SecretStoreShape>()(
  "auto/SecretStore",
) {}

/** The queue's FIFO order: `queuedAt`, then `id`. */
export const byQueueOrder = (a: Run, b: Run): number =>
  a.queuedAt === b.queuedAt ? a.id.localeCompare(b.id) : a.queuedAt.localeCompare(b.queuedAt);

export type RunFilter = {
  readonly automationId?: AutomationId | undefined;
  readonly status?: RunStatus | undefined;
  readonly limit: number;
};

export type EnqueueResult = {
  readonly run: Run;
  /** The returned run is an existing one with the same dedupe key. */
  readonly duplicate: boolean;
};

export type ClaimInput = {
  readonly workerId: string;
  readonly slots: number;
  readonly now: string;
  readonly leaseExpiresAt: string;
};

export type FinishInput = {
  readonly id: RunId;
  readonly workerId: string;
  readonly status: FinishStatus;
  readonly exitCode: number | null;
  readonly error: string | null;
  readonly finishedAt: string;
};

export type ExpiredLeases = {
  /** Back to queued with their attempt kept, to be resumed. */
  readonly requeued: ReadonlyArray<Run>;
  /** Out of attempts. */
  readonly interrupted: ReadonlyArray<Run>;
  /** Cancel was requested before the worker was lost. */
  readonly cancelled: ReadonlyArray<Run>;
};

export type RunStoreShape = {
  /**
   * Inserts `run`, unless `dedupeStatuses` is non-empty, the run has a dedupe
   * key, and a run of the same automation with that key is in one of those
   * statuses: then that run is returned instead.
   */
  readonly enqueue: (
    run: Run,
    dedupeStatuses: ReadonlyArray<RunStatus>,
  ) => Effect.Effect<EnqueueResult, RunStorageError>;
  readonly get: (id: RunId) => Effect.Effect<Run | undefined, RunStorageError>;
  /** Newest first. */
  readonly list: (filter: RunFilter) => Effect.Effect<ReadonlyArray<Run>, RunStorageError>;
  /**
   * Atomically moves up to `slots` queued runs to running for `workerId`, FIFO
   * by queuedAt, never past an automation's `concurrency` running runs; a run
   * whose automation no longer exists is never claimed. Increments `attempt`;
   * `startedAt` keeps the first claim's time. Returns the runs in queue order.
   */
  readonly claim: (input: ClaimInput) => Effect.Effect<ReadonlyArray<Run>, RunStorageError>;
  /** Extends the lease of a run `workerId` holds; `undefined` when it holds none. */
  readonly heartbeat: (input: {
    readonly id: RunId;
    readonly workerId: string;
    readonly leaseExpiresAt: string;
  }) => Effect.Effect<Run | undefined, RunStorageError>;
  /** Finishes a run `workerId` holds; `undefined` when it holds none. */
  readonly finish: (input: FinishInput) => Effect.Effect<Run | undefined, RunStorageError>;
  /**
   * A queued run becomes cancelled; a running one gets `cancelRequested`; a
   * finished one is unchanged. Returns the run after the change.
   */
  readonly cancel: (input: {
    readonly id: RunId;
    readonly finishedAt: string;
  }) => Effect.Effect<Run | undefined, RunStorageError>;
  /**
   * Cancels every queued run whose automation no longer exists and returns
   * them. Called after an automation is deleted and before every claim, so a
   * run queued while its automation was being deleted is settled too.
   */
  readonly cancelOrphaned: (
    finishedAt: string,
  ) => Effect.Effect<ReadonlyArray<Run>, RunStorageError>;
  /** Settles every running run whose lease ended before `now`. */
  readonly expireLeases: (now: string) => Effect.Effect<ExpiredLeases, RunStorageError>;
};

export class RunStore extends Context.Service<RunStore, RunStoreShape>()("auto/RunStore") {}

export type LogChunkRecord = {
  readonly stream: LogStream;
  readonly text: string;
  readonly at: string;
};

export type RunLogStoreShape = {
  /** Appends chunks with consecutive `seq` numbers (from 1) and returns the last one. */
  readonly append: (
    runId: RunId,
    chunks: ReadonlyArray<LogChunkRecord>,
  ) => Effect.Effect<number, RunStorageError>;
  /** Chunks with `seq > after`, ascending. */
  readonly list: (
    runId: RunId,
    page: { readonly after: number; readonly limit: number },
  ) => Effect.Effect<ReadonlyArray<RunLogChunk>, RunStorageError>;
  /** 0 when the run has no chunks. */
  readonly lastSeq: (runId: RunId) => Effect.Effect<number, RunStorageError>;
};

export class RunLogStore extends Context.Service<RunLogStore, RunLogStoreShape>()(
  "auto/RunLogStore",
) {}

export type DeliveryFilter = {
  readonly automationId?: AutomationId | undefined;
  readonly status?: DeliveryStatus | undefined;
  readonly limit: number;
};

export type DeliveryStoreShape = {
  readonly insert: (delivery: Delivery) => Effect.Effect<void, DeliveryStorageError>;
  readonly update: (delivery: Delivery) => Effect.Effect<void, DeliveryStorageError>;
  readonly get: (id: DeliveryId) => Effect.Effect<Delivery | undefined, DeliveryStorageError>;
  /** Newest first. */
  readonly list: (
    filter: DeliveryFilter,
  ) => Effect.Effect<ReadonlyArray<Delivery>, DeliveryStorageError>;
};

export class DeliveryStore extends Context.Service<DeliveryStore, DeliveryStoreShape>()(
  "auto/DeliveryStore",
) {}

/** Every store a platform provides. */
export type Stores = AutomationStore | SecretStore | RunStore | RunLogStore | DeliveryStore;
