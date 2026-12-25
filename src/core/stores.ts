/**
 * Storage contracts. Memory adapters live in `./memory/`; the platform provides
 * durable ones, and `storeContract` (`./testing.ts`) holds every adapter to
 * the same behavior. `AutomationStore.remove`, `RunStore.enqueue`,
 * `claim`, `cancel`, `expireLeases`, `finish`, `RunLogStore.append` and `RunSpanStore.append` are store operations because
 * each must be atomic (one SQL statement or batch).
 */
import { Context, type Effect, Schema } from "effect";
import type { Automation, AutomationStorageError } from "../domain/Automation.ts";
import type { Delivery, DeliveryStatus, DeliveryStorageError } from "../domain/Delivery.ts";
import {
  type AutomationId,
  type DeliveryId,
  type InvitationId,
  type RunId,
  SecretId,
  Timestamp,
  type UserId,
} from "../domain/Ids.ts";
import type { Notification, NotificationStorageError } from "../domain/Notification.ts";
import type { ScheduleState, ScheduleStorageError } from "../domain/Schedule.ts";
import type {
  FinishStatus,
  LogStream,
  Run,
  RunLogChunk,
  RunStatus,
  RunStorageError,
} from "../domain/Run.ts";
import { SecretName, type SecretStorageError } from "../domain/Secret.ts";
import type { RunSpan, Span } from "../domain/Span.ts";
import type { Invitation, Member, Role, TeamStorageError } from "../domain/Team.ts";

export type AutomationStoreShape = {
  readonly insert: (automation: Automation) => Effect.Effect<void, AutomationStorageError>;
  /** Writes only an existing automation; `false` when there is none. */
  readonly update: (automation: Automation) => Effect.Effect<boolean, AutomationStorageError>;
  /** Newest first. */
  readonly list: () => Effect.Effect<ReadonlyArray<Automation>, AutomationStorageError>;
  readonly get: (id: AutomationId) => Effect.Effect<Automation | undefined, AutomationStorageError>;
  /**
   * Deletes the automation and cancels its queued runs in one step (running
   * runs go on). `false` when there is no such automation.
   */
  readonly remove: (input: {
    readonly id: AutomationId;
    readonly finishedAt: string;
  }) => Effect.Effect<boolean, AutomationStorageError>;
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

/** What `SecretStore.update` writes; `lastUsedAt` is only ever set by `markUsed`. */
export type SecretChange = Pick<
  StoredSecret,
  "id" | "description" | "ciphertext" | "iv" | "updatedAt"
>;

export type SecretStoreShape = {
  /** `false` when the name is taken (the name is unique). */
  readonly insert: (secret: StoredSecret) => Effect.Effect<boolean, SecretStorageError>;
  /** Writes only an existing secret; `false` when there is none. */
  readonly update: (change: SecretChange) => Effect.Effect<boolean, SecretStorageError>;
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

/** A claimed run with its automation, read in the same atomic step. */
export type ClaimedRow = {
  readonly run: Run;
  readonly automation: Automation;
};

export type ClaimInput = {
  readonly workerId: string;
  readonly slots: number;
  readonly now: string;
  readonly leaseExpiresAt: string;
};

/**
 * A run-scoped write's lease: it acts only while the run is `running` with
 * this `workerId` and `attempt` (a re-claim is a new attempt, even by the
 * same worker).
 */
export type LeaseInput = {
  readonly id: RunId;
  readonly workerId: string;
  readonly attempt: number;
};

export type FinishInput = LeaseInput & {
  readonly status: FinishStatus;
  readonly exitCode: number | null;
  readonly error: string | null;
  readonly result: unknown;
  readonly finishedAt: string;
};

export type ExpiredLeases = {
  /** Back to queued with their attempt kept, to be resumed. */
  readonly requeued: ReadonlyArray<Run>;
  /** Out of attempts. */
  readonly interrupted: ReadonlyArray<Run>;
  /** Cancel was requested before the worker was lost, or the automation was deleted. */
  readonly cancelled: ReadonlyArray<Run>;
};

/** The `error` of a run `expireLeases` cancels. */
export const LOST_WHILE_CANCELLING = "worker lost while cancelling";
export const LOST_AFTER_DELETE = "worker lost after its automation was deleted";

export type RunStoreShape = {
  /**
   * Inserts `run`, unless `dedupeStatuses` is non-empty, the run has a dedupe
   * key, and a run of the same automation with that key is in one of those
   * statuses: then that run is returned instead. `undefined` (nothing
   * inserted) when the run's automation does not exist.
   */
  readonly enqueue: (
    run: Run,
    dedupeStatuses: ReadonlyArray<RunStatus>,
  ) => Effect.Effect<EnqueueResult | undefined, RunStorageError>;
  readonly get: (id: RunId) => Effect.Effect<Run | undefined, RunStorageError>;
  /** Newest first. */
  readonly list: (filter: RunFilter) => Effect.Effect<ReadonlyArray<Run>, RunStorageError>;
  /**
   * Atomically moves up to `slots` queued runs to running for `workerId`, FIFO
   * by queuedAt, never past an automation's `concurrency` running runs.
   * Increments `attempt`; `startedAt` keeps the first claim's time. Returns the
   * runs in queue order, each with its automation.
   */
  readonly claim: (input: ClaimInput) => Effect.Effect<ReadonlyArray<ClaimedRow>, RunStorageError>;
  /** Extends the run's lease; `undefined` when the run is not held under this lease. */
  readonly heartbeat: (
    input: LeaseInput & { readonly leaseExpiresAt: string },
  ) => Effect.Effect<Run | undefined, RunStorageError>;
  /** Finishes the run held under this lease; `undefined` (nothing written) when it is not. */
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
   * Settles every running run whose lease ended before `now`: cancelled when
   * cancel was requested or its automation was deleted, else requeued while
   * `attempt < maxAttempts`, else interrupted (a finished one carries the reason
   * in its `error`).
   */
  readonly expireLeases: (now: string) => Effect.Effect<ExpiredLeases, RunStorageError>;
};

export class RunStore extends Context.Service<RunStore, RunStoreShape>()("auto/RunStore") {}

export type LogChunkRecord = {
  readonly stream: LogStream;
  readonly text: string;
  readonly at: string;
};

export type RunLogStoreShape = {
  /**
   * Appends chunks with consecutive `seq` numbers (from 1) and returns the last
   * one, while the run is held under this lease; `undefined` (nothing
   * appended) when it is not.
   */
  readonly append: (
    input: LeaseInput & { readonly chunks: ReadonlyArray<LogChunkRecord> },
  ) => Effect.Effect<number | undefined, RunStorageError>;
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

export type RunSpanStoreShape = {
  /**
   * Appends the spans the run does not have yet (by trace and span id) in order,
   * with ascending `seq` numbers (from 1, gaps allowed), and returns the last
   * one, while the run is held under this lease; `undefined` (nothing appended)
   * when it is not.
   */
  readonly append: (
    input: LeaseInput & { readonly spans: ReadonlyArray<Span> },
  ) => Effect.Effect<number | undefined, RunStorageError>;
  /** Spans with `seq > after`, ascending. */
  readonly list: (
    runId: RunId,
    page: { readonly after: number; readonly limit: number },
  ) => Effect.Effect<ReadonlyArray<RunSpan>, RunStorageError>;
  /** 0 when the run has no spans. */
  readonly lastSeq: (runId: RunId) => Effect.Effect<number, RunStorageError>;
};

export class RunSpanStore extends Context.Service<RunSpanStore, RunSpanStoreShape>()(
  "auto/RunSpanStore",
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

export type NotificationFilter = {
  readonly automationId?: AutomationId | undefined;
  readonly runId?: RunId | undefined;
  readonly limit: number;
};

export type NotificationStoreShape = {
  readonly record: (notification: Notification) => Effect.Effect<void, NotificationStorageError>;
  /** Newest first. */
  readonly list: (
    filter: NotificationFilter,
  ) => Effect.Effect<ReadonlyArray<Notification>, NotificationStorageError>;
};

export class NotificationStore extends Context.Service<NotificationStore, NotificationStoreShape>()(
  "auto/NotificationStore",
) {}

export type ScheduleStoreShape = {
  /**
   * Atomically advances an automation's latest claimed slot to `slot` when it
   * is newer than the stored one; `true` when this call advanced it. Two
   * tickers claiming the same slot cannot both succeed.
   */
  readonly claimSlot: (input: {
    readonly automationId: AutomationId;
    readonly slot: Timestamp;
  }) => Effect.Effect<boolean, ScheduleStorageError>;
  readonly get: (
    automationId: AutomationId,
  ) => Effect.Effect<ScheduleState | undefined, ScheduleStorageError>;
};

export class ScheduleStore extends Context.Service<ScheduleStore, ScheduleStoreShape>()(
  "auto/ScheduleStore",
) {}

/** The members are the sign-in library's users: it adds them, this store reads and changes them. */
export type TeamStoreShape = {
  /** By name. */
  readonly listMembers: () => Effect.Effect<ReadonlyArray<Member>, TeamStorageError>;
  readonly getMember: (id: UserId) => Effect.Effect<Member | undefined, TeamStorageError>;
  readonly findMember: (email: string) => Effect.Effect<Member | undefined, TeamStorageError>;
  readonly setRole: (id: UserId, role: Role) => Effect.Effect<void, TeamStorageError>;
  /** With their sessions and linked accounts. */
  readonly removeMember: (id: UserId) => Effect.Effect<void, TeamStorageError>;
  /** Those expiring after `now`, newest first. */
  readonly listInvitations: (
    now: string,
  ) => Effect.Effect<ReadonlyArray<Invitation>, TeamStorageError>;
  readonly getInvitation: (
    id: InvitationId,
  ) => Effect.Effect<Invitation | undefined, TeamStorageError>;
  readonly findInvitation: (
    email: string,
    now: string,
  ) => Effect.Effect<Invitation | undefined, TeamStorageError>;
  /** Replaces the address's invitation, if it has one. */
  readonly putInvitation: (invitation: Invitation) => Effect.Effect<void, TeamStorageError>;
  readonly removeInvitation: (id: InvitationId) => Effect.Effect<void, TeamStorageError>;
};

export class TeamStore extends Context.Service<TeamStore, TeamStoreShape>()("auto/TeamStore") {}

/** Every store a platform provides. */
export type Stores =
  | AutomationStore
  | SecretStore
  | RunStore
  | RunLogStore
  | RunSpanStore
  | DeliveryStore
  | NotificationStore
  | ScheduleStore
  | TeamStore;
