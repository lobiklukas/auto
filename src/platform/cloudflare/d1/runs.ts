/**
 * The D1 RunStore. Every state change is one conditional UPDATE (or one batch,
 * which D1 runs as a transaction), so two workers never claim the same run and
 * a lost lease is settled exactly once.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  byQueueOrder,
  type ClaimedRow,
  LOST_AFTER_DELETE,
  LOST_WHILE_CANCELLING,
  RunStore,
  type RunStoreShape,
} from "../../../core/stores.ts";
import { type Run, Run as RunSchema, RunStorageError } from "../../../domain/Run.ts";
import { AUTOMATION_COLUMNS, AutomationRow } from "./automations.ts";
import { HELD_UNDER_LEASE } from "./lease.ts";
import { type D1Client, d1Query, placeholders } from "./query.ts";
import { appendStatements } from "./runLogs.ts";

const COLUMNS =
  "id, automation_id AS automationId, delivery_id AS deliveryId, status, event, dedupe_key AS dedupeKey, attempt, max_attempts AS maxAttempts, cancel_requested AS cancelRequested, worker_id AS workerId, lease_expires_at AS leaseExpiresAt, exit_code AS exitCode, error, queued_at AS queuedAt, started_at AS startedAt, finished_at AS finishedAt";

/** A stored run; `event` is JSON text and `cancel_requested` is 0/1. */
const RunRow = Schema.Struct({
  ...RunSchema.fields,
  event: Schema.fromJsonString(Schema.Unknown),
  cancelRequested: Schema.BooleanFromBit,
});

/**
 * FIFO among queued runs, never past an automation's concurrency: a queued
 * run is claimable when the automation's running count plus its position
 * among that automation's queued runs stays within the limit.
 */
const CLAIM = `
UPDATE runs
SET status = 'running', attempt = attempt + 1, worker_id = ?1, lease_expires_at = ?2,
    started_at = COALESCE(started_at, ?3)
WHERE status = 'queued' AND id IN (
  SELECT id FROM (
    SELECT r.id AS id, r.queued_at AS queued_at, a.concurrency AS concurrency,
      ROW_NUMBER() OVER (PARTITION BY r.automation_id ORDER BY r.queued_at, r.id) AS position,
      (SELECT COUNT(*) FROM runs x WHERE x.automation_id = r.automation_id AND x.status = 'running') AS active
    FROM runs r JOIN automations a ON a.id = r.automation_id
    WHERE r.status = 'queued'
  )
  WHERE active + position <= concurrency
  ORDER BY queued_at, id
  LIMIT ?4
)
RETURNING ${COLUMNS}`;

/** Run in the claim's batch: the automations of the worker's running runs, a superset of the claimed ones'. */
const CLAIMED_AUTOMATIONS = `
SELECT ${AUTOMATION_COLUMNS} FROM automations
WHERE id IN (SELECT automation_id FROM runs WHERE status = 'running' AND worker_id = ?)`;

const AUTOMATION_EXISTS = "EXISTS (SELECT 1 FROM automations WHERE id = ?)";

const INSERT_COLUMNS =
  "id, automation_id, delivery_id, status, event, dedupe_key, attempt, max_attempts, cancel_requested, worker_id, lease_expires_at, exit_code, error, queued_at, started_at, finished_at";

const LEASE_ENDED = "status = 'running' AND lease_expires_at < ?1";

export const makeD1RunStore = (raw: D1Client): RunStoreShape => {
  const query = d1Query(raw, (message) => new RunStorageError({ message }));
  const decodeAll = (rows: ReadonlyArray<unknown>) => query.decodeAll(RunRow, rows);
  const decodeFirst = (
    rows: ReadonlyArray<unknown> | undefined,
  ): Effect.Effect<Run | undefined, RunStorageError> => {
    const row = rows?.[0];
    return row === undefined ? Effect.succeed(undefined) : query.decode(RunRow, row);
  };
  /** The run's columns in `INSERT_COLUMNS` order. */
  const values = Effect.fn("D1RunStore.values")(function* (run: Run) {
    const row = yield* query.encode(RunRow, run);
    return [
      row.id,
      row.automationId,
      row.deliveryId,
      row.status,
      row.event,
      row.dedupeKey,
      row.attempt,
      row.maxAttempts,
      row.cancelRequested,
      row.workerId,
      row.leaseExpiresAt,
      row.exitCode,
      row.error,
      row.queuedAt,
      row.startedAt,
      row.finishedAt,
    ];
  });

  return RunStore.of({
    enqueue: Effect.fn("D1RunStore.enqueue")(function* (run, dedupeStatuses) {
      const columns = yield* values(run);
      const insert = `INSERT INTO runs (${INSERT_COLUMNS}) SELECT ${placeholders(16)} WHERE ${AUTOMATION_EXISTS}`;
      if (run.dedupeKey === null || dedupeStatuses.length === 0) {
        const changes = yield* query.run(raw.prepare(insert).bind(...columns, run.automationId));
        return changes > 0 ? { run, duplicate: false } : undefined;
      }
      const match = `automation_id = ? AND dedupe_key = ? AND status IN (${placeholders(dedupeStatuses.length)})`;
      const matchValues = [run.automationId, run.dedupeKey, ...dedupeStatuses];
      const [inserted = [], existing] = yield* query.batch([
        raw
          .prepare(`${insert} AND NOT EXISTS (SELECT 1 FROM runs WHERE ${match}) RETURNING id`)
          .bind(...columns, run.automationId, ...matchValues),
        raw
          .prepare(
            `SELECT ${COLUMNS} FROM runs WHERE ${match} AND ${AUTOMATION_EXISTS} ORDER BY queued_at, id LIMIT 1`,
          )
          .bind(...matchValues, run.automationId),
      ]);
      if (inserted.length > 0) return { run, duplicate: false };
      const found = yield* decodeFirst(existing);
      return found === undefined ? undefined : { run: found, duplicate: true };
    }),
    get: Effect.fn("D1RunStore.get")(function* (id) {
      return yield* decodeFirst(
        yield* query.all(raw.prepare(`SELECT ${COLUMNS} FROM runs WHERE id = ?`).bind(id)),
      );
    }),
    list: Effect.fn("D1RunStore.list")(function* ({ automationId, status, limit }) {
      const rows = yield* query.all(
        raw
          .prepare(
            `SELECT ${COLUMNS} FROM runs WHERE (?1 IS NULL OR automation_id = ?1) AND (?2 IS NULL OR status = ?2) ORDER BY queued_at DESC, id DESC LIMIT ?3`,
          )
          .bind(automationId ?? null, status ?? null, limit),
      );
      return yield* decodeAll(rows);
    }),
    claim: Effect.fn("D1RunStore.claim")(function* ({ workerId, slots, now, leaseExpiresAt }) {
      const [runRows = [], automationRows = []] = yield* query.batch([
        raw.prepare(CLAIM).bind(workerId, leaseExpiresAt, now, slots),
        raw.prepare(CLAIMED_AUTOMATIONS).bind(workerId),
      ]);
      const runs = yield* decodeAll(runRows);
      const automations = yield* query.decodeAll(AutomationRow, automationRows);
      const byId = new Map(automations.map((automation) => [automation.id, automation]));
      return yield* Effect.forEach([...runs].sort(byQueueOrder), (run) => {
        const automation = byId.get(run.automationId);
        return automation === undefined
          ? Effect.fail(
              new RunStorageError({ message: `claimed ${run.id} without its automation` }),
            )
          : Effect.succeed<ClaimedRow>({ run, automation });
      });
    }),
    heartbeat: Effect.fn("D1RunStore.heartbeat")(function* ({ leaseExpiresAt, ...lease }) {
      return yield* decodeFirst(
        yield* query.all(
          raw
            .prepare(
              `UPDATE runs SET lease_expires_at = ?4 WHERE ${HELD_UNDER_LEASE} RETURNING ${COLUMNS}`,
            )
            .bind(lease.id, lease.workerId, lease.attempt, leaseExpiresAt),
        ),
      );
    }),
    // The last log line goes first in the batch: it is appended only while the lease is held.
    finish: Effect.fn("D1RunStore.finish")(function* ({
      status,
      exitCode,
      error,
      finishedAt,
      systemLine,
      ...lease
    }) {
      const update = raw
        .prepare(
          `UPDATE runs SET status = ?4, exit_code = ?5, error = ?6, finished_at = ?7, lease_expires_at = NULL
           WHERE ${HELD_UNDER_LEASE} RETURNING ${COLUMNS}`,
        )
        .bind(lease.id, lease.workerId, lease.attempt, status, exitCode, error, finishedAt);
      if (systemLine === undefined) return yield* decodeFirst(yield* query.all(update));
      const append = yield* appendStatements(raw, query, lease, [
        { stream: "system", text: systemLine, at: finishedAt },
      ]);
      const results = yield* query.batch([...append, update]);
      return yield* decodeFirst(results.at(-1));
    }),
    cancel: Effect.fn("D1RunStore.cancel")(function* ({ id, finishedAt }) {
      return yield* decodeFirst(
        yield* query.all(
          raw
            .prepare(
              `UPDATE runs SET
                 status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
                 finished_at = CASE WHEN status = 'queued' THEN ? ELSE finished_at END,
                 cancel_requested = CASE WHEN status IN ('queued', 'running') THEN 1 ELSE cancel_requested END
               WHERE id = ? RETURNING ${COLUMNS}`,
            )
            .bind(finishedAt, id),
        ),
      );
    }),
    expireLeases: Effect.fn("D1RunStore.expireLeases")(function* (now) {
      const [cancelled = [], interrupted = [], requeued = []] = yield* query.batch([
        raw
          .prepare(
            `UPDATE runs SET status = 'cancelled', finished_at = ?1, worker_id = NULL, lease_expires_at = NULL,
               error = CASE WHEN cancel_requested = 1 THEN ?2 ELSE ?3 END, cancel_requested = 1
             WHERE ${LEASE_ENDED}
               AND (cancel_requested = 1 OR automation_id NOT IN (SELECT id FROM automations))
             RETURNING ${COLUMNS}`,
          )
          .bind(now, LOST_WHILE_CANCELLING, LOST_AFTER_DELETE),
        raw
          .prepare(
            `UPDATE runs SET status = 'interrupted', finished_at = ?1, worker_id = NULL, lease_expires_at = NULL,
               error = 'worker lost after ' || attempt || ' of ' || max_attempts || ' attempts'
             WHERE ${LEASE_ENDED} AND attempt >= max_attempts RETURNING ${COLUMNS}`,
          )
          .bind(now),
        raw
          .prepare(
            `UPDATE runs SET status = 'queued', worker_id = NULL, lease_expires_at = NULL
             WHERE ${LEASE_ENDED} RETURNING ${COLUMNS}`,
          )
          .bind(now),
      ]);
      return {
        cancelled: yield* decodeAll(cancelled),
        interrupted: yield* decodeAll(interrupted),
        requeued: yield* decodeAll(requeued),
      };
    }),
  });
};
