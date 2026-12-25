import { Effect, Schema } from "effect";
import { RunSpanStore, type RunSpanStoreShape } from "../../core/stores.ts";
import { RunId } from "../../domain/Ids.ts";
import { RunStorageError } from "../../domain/Run.ts";
import { type RunSpan, Span } from "../../domain/Span.ts";
import { LEASE_HELD } from "./lease.ts";
import { type D1Client, type D1Statement, d1Query } from "./query.ts";

const LastSeq = Schema.Struct({ lastSeq: Schema.Int });
const Appended = Schema.Struct({ lastSeq: Schema.Int, owned: Schema.BooleanFromBit });

const { traceId, spanId, ...spanFields } = Span.fields;
/** The `span` column: what has no column of its own. */
const StoredSpan = Schema.fromJsonString(Schema.Struct(spanFields));

const SpanRow = Schema.Struct({
  runId: RunId,
  seq: Schema.Int,
  attempt: Schema.Int,
  traceId,
  spanId,
  span: StoredSpan,
});

/** Spans as the JSON array `json_each` reads in `APPEND`; `span` is text already. */
const AppendedSpans = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ traceId, spanId, span: Schema.String })),
);

/**
 * One statement appends every span (`?4`, a JSON array) after the run's last
 * `seq`, in array order, only while the lease is held; a span it already has is skipped.
 */
const APPEND = `
INSERT INTO run_spans (run_id, seq, attempt, trace_id, span_id, span)
SELECT ?1, base.seq + j.key + 1, ?3, json_extract(j.value, '$.traceId'),
       json_extract(j.value, '$.spanId'), json_extract(j.value, '$.span')
FROM json_each(?4) AS j, (SELECT COALESCE(MAX(seq), 0) AS seq FROM run_spans WHERE run_id = ?1) AS base
WHERE ${LEASE_HELD}
ON CONFLICT (run_id, trace_id, span_id) DO NOTHING`;

/** The JSON one `APPEND` binds at most; escaping can double it, still under D1's 2 MB per string. */
const MAX_APPEND_CHARS = 256_000;

type EncodedSpan = { readonly traceId: string; readonly spanId: string; readonly span: string };

/** `spans` in order, split so no group's JSON exceeds `MAX_APPEND_CHARS` unless one span alone does. */
const appendGroups = (
  spans: ReadonlyArray<EncodedSpan>,
): ReadonlyArray<ReadonlyArray<EncodedSpan>> => {
  const groups: Array<Array<EncodedSpan>> = [];
  let size = 0;
  for (const span of spans) {
    const current = groups.at(-1);
    if (current === undefined || size + span.span.length > MAX_APPEND_CHARS) {
      groups.push([span]);
      size = span.span.length;
    } else {
      current.push(span);
      size += span.span.length;
    }
  }
  return groups;
};

export const makeD1RunSpanStore = (raw: D1Client): RunSpanStoreShape => {
  const query = d1Query(raw, (message) => new RunStorageError({ message }));

  return RunSpanStore.of({
    // One batch is one transaction: the append and the read of its result see the same lease.
    append: Effect.fn("D1RunSpanStore.append")(function* ({ spans, ...lease }) {
      const encoded = yield* Effect.forEach(spans, (span) =>
        query.encode(StoredSpan, span).pipe(
          Effect.map((json): EncodedSpan => ({
            traceId: span.traceId,
            spanId: span.spanId,
            span: json,
          })),
        ),
      );
      const appends = yield* Effect.forEach(appendGroups(encoded), (group) =>
        query
          .encode(AppendedSpans, group)
          .pipe(
            Effect.map((json): D1Statement =>
              raw.prepare(APPEND).bind(lease.id, lease.workerId, lease.attempt, json),
            ),
          ),
      );
      const results = yield* query.batch([
        ...appends,
        raw
          .prepare(
            `SELECT COALESCE(MAX(seq), 0) AS lastSeq, ${LEASE_HELD} AS owned FROM run_spans WHERE run_id = ?1`,
          )
          .bind(lease.id, lease.workerId, lease.attempt),
      ]);
      const row = yield* query.decode(Appended, results.at(-1)?.[0]);
      return row.owned ? row.lastSeq : undefined;
    }),
    list: Effect.fn("D1RunSpanStore.list")(function* (runId, { after, limit }) {
      const rows = yield* query.all(
        raw
          .prepare(
            `SELECT run_id AS runId, seq, attempt, trace_id AS traceId, span_id AS spanId, span
             FROM run_spans WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
          )
          .bind(runId, after, limit),
      );
      const decoded = yield* query.decodeAll(SpanRow, rows);
      return decoded.map(({ span, ...row }): RunSpan => ({ ...row, ...span }));
    }),
    lastSeq: Effect.fn("D1RunSpanStore.lastSeq")(function* (runId) {
      const row = yield* query.decode(
        LastSeq,
        yield* query.first(
          raw
            .prepare("SELECT COALESCE(MAX(seq), 0) AS lastSeq FROM run_spans WHERE run_id = ?")
            .bind(runId),
        ),
      );
      return row.lastSeq;
    }),
  });
};
