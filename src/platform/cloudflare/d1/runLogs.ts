import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  type LeaseInput,
  type LogChunkRecord,
  RunLogStore,
  type RunLogStoreShape,
} from "../../../core/stores.ts";
import { LogStream, RunLogChunk, RunStorageError } from "../../../domain/Run.ts";
import { type D1Client, type D1Query, type D1Statement, d1Query } from "./query.ts";

const LastSeq = Schema.Struct({ lastSeq: Schema.Int });
const Appended = Schema.Struct({ lastSeq: Schema.Int, owned: Schema.BooleanFromBit });

/** Chunks as the JSON array `json_each` reads in `APPEND`. */
const StoredChunks = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ stream: LogStream, text: Schema.String, at: Schema.String })),
);

/** A `runs` condition: `?1` (run id) is running under the lease of `?2` (worker id) and `?3` (attempt). */
export const HELD_UNDER_LEASE =
  "id = ?1 AND status = 'running' AND worker_id = ?2 AND attempt = ?3";

const LEASE_HELD = `EXISTS (SELECT 1 FROM runs WHERE ${HELD_UNDER_LEASE})`;

/**
 * One statement appends every chunk (`?4`, a JSON array) after the run's last
 * `seq`, in array order, only while the lease is held.
 */
const APPEND = `
INSERT INTO run_logs (run_id, seq, stream, text, at)
SELECT ?1, base.seq + j.key + 1, json_extract(j.value, '$.stream'), json_extract(j.value, '$.text'),
       json_extract(j.value, '$.at')
FROM json_each(?4) AS j, (SELECT COALESCE(MAX(seq), 0) AS seq FROM run_logs WHERE run_id = ?1) AS base
WHERE ${LEASE_HELD}`;

/**
 * The text one `APPEND` binds at most. D1 caps a bound string at 2 MB; even
 * fully escaped (6 chars per char) or non-ASCII (3 bytes per char) text this
 * size stays under it.
 */
const MAX_APPEND_TEXT_CHARS = 256_000;

/**
 * `chunks` in order, split so no group's text exceeds `MAX_APPEND_TEXT_CHARS`
 * (a chunk is far smaller: `LogChunkInput` caps it at `MAX_LOG_CHUNK_CHARS`).
 */
const appendGroups = (
  chunks: ReadonlyArray<LogChunkRecord>,
): ReadonlyArray<ReadonlyArray<LogChunkRecord>> => {
  const groups: Array<Array<LogChunkRecord>> = [];
  let size = 0;
  for (const chunk of chunks) {
    const current = groups.at(-1);
    if (current === undefined || size + chunk.text.length > MAX_APPEND_TEXT_CHARS) {
      groups.push([chunk]);
      size = chunk.text.length;
    } else {
      current.push(chunk);
      size += chunk.text.length;
    }
  }
  return groups;
};

/**
 * The statements that append `chunks` under `lease`, usually one; run them in
 * one batch (a transaction) with whatever depends on them.
 */
export const appendStatements = Effect.fn("D1RunLogStore.appendStatements")(function* <E>(
  raw: D1Client,
  query: D1Query<E>,
  lease: LeaseInput,
  chunks: ReadonlyArray<LogChunkRecord>,
) {
  return yield* Effect.forEach(appendGroups(chunks), (group) =>
    query
      .encode(StoredChunks, group)
      .pipe(
        Effect.map((encoded): D1Statement =>
          raw.prepare(APPEND).bind(lease.id, lease.workerId, lease.attempt, encoded),
        ),
      ),
  );
});

export const makeD1RunLogStore = (raw: D1Client): RunLogStoreShape => {
  const query = d1Query(raw, (message) => new RunStorageError({ message }));

  return RunLogStore.of({
    // One batch is one transaction: the append and the read of its result see the same lease.
    append: Effect.fn("D1RunLogStore.append")(function* ({ chunks, ...lease }) {
      const results = yield* query.batch([
        ...(yield* appendStatements(raw, query, lease, chunks)),
        raw
          .prepare(
            `SELECT COALESCE(MAX(seq), 0) AS lastSeq, ${LEASE_HELD} AS owned FROM run_logs WHERE run_id = ?1`,
          )
          .bind(lease.id, lease.workerId, lease.attempt),
      ]);
      const row = yield* query.decode(Appended, results.at(-1)?.[0]);
      return row.owned ? row.lastSeq : undefined;
    }),
    list: Effect.fn("D1RunLogStore.list")(function* (runId, { after, limit }) {
      const rows = yield* query.all(
        raw
          .prepare(
            "SELECT run_id AS runId, seq, stream, text, at FROM run_logs WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?",
          )
          .bind(runId, after, limit),
      );
      return yield* query.decodeAll(RunLogChunk, rows);
    }),
    lastSeq: Effect.fn("D1RunLogStore.lastSeq")(function* (runId) {
      const row = yield* query.decode(
        LastSeq,
        yield* query.first(
          raw
            .prepare("SELECT COALESCE(MAX(seq), 0) AS lastSeq FROM run_logs WHERE run_id = ?")
            .bind(runId),
        ),
      );
      return row.lastSeq;
    }),
  });
};
