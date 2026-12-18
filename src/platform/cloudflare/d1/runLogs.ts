import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { RunLogStore, type RunLogStoreShape } from "../../../core/stores.ts";
import { RunLogChunk, RunStorageError } from "../../../domain/Run.ts";
import { type D1Client, d1Query } from "./query.ts";

const LastSeq = Schema.Struct({ lastSeq: Schema.Int });
const Appended = Schema.Struct({ lastSeq: Schema.Int, owned: Schema.BooleanFromBit });

const LEASE_HELD =
  "EXISTS (SELECT 1 FROM runs WHERE id = ? AND status = 'running' AND worker_id = ?)";

export const makeD1RunLogStore = (raw: D1Client): RunLogStoreShape => {
  const query = d1Query(raw, (message) => new RunStorageError({ message }));
  const lastSeqStatement = (runId: string) =>
    raw
      .prepare("SELECT COALESCE(MAX(seq), 0) AS lastSeq FROM run_logs WHERE run_id = ?")
      .bind(runId);

  return RunLogStore.of({
    // One batch is one transaction: the lease is checked once for every chunk,
    // and each chunk's MAX(seq) + 1 sees the chunk before it.
    append: Effect.fn("D1RunLogStore.append")(function* ({ runId, workerId, chunks }) {
      const results = yield* query.batch([
        ...chunks.map((chunk) =>
          raw
            .prepare(
              `INSERT INTO run_logs (run_id, seq, stream, text, at) SELECT ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM run_logs WHERE run_id = ?), ?, ?, ? WHERE ${LEASE_HELD}`,
            )
            .bind(runId, runId, chunk.stream, chunk.text, chunk.at, runId, workerId),
        ),
        raw
          .prepare(
            `SELECT COALESCE(MAX(seq), 0) AS lastSeq, ${LEASE_HELD} AS owned FROM run_logs WHERE run_id = ?`,
          )
          .bind(runId, workerId, runId),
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
      const row = yield* query.decode(LastSeq, yield* query.first(lastSeqStatement(runId)));
      return row.lastSeq;
    }),
  });
};
