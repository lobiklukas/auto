/**
 * A run's trace: the OpenTelemetry spans its workflow recorded, decoded from
 * the OTLP/JSON it appends to `AUTO_TRACE_FILE`. Only ended spans are recorded,
 * so while a run is going a span's parent may still be missing.
 */
import { Schema } from "effect";
import { RunId } from "./Ids.ts";

export const SpanKind = Schema.Literals(["internal", "server", "client", "producer", "consumer"]);
export type SpanKind = typeof SpanKind.Type;

export const SpanStatus = Schema.Literals(["unset", "ok", "error"]);
export type SpanStatus = typeof SpanStatus.Type;

/** Trace and span ids are hex in OTLP/JSON; only their length is checked. */
const OtelId = Schema.String.pipe(Schema.check(Schema.isBetweenLength(1, 64)));

/** Unix time in milliseconds; the fraction carries microseconds. */
const UnixMs = Schema.Finite;

export const SpanAttributes = Schema.Record(Schema.String, Schema.Unknown);
export type SpanAttributes = typeof SpanAttributes.Type;

export const SpanEvent = Schema.Struct({
  name: Schema.String,
  timeMs: UnixMs,
  attributes: SpanAttributes,
});
export type SpanEvent = typeof SpanEvent.Type;

/** A span as the worker ships it. */
export const Span = Schema.Struct({
  traceId: OtelId,
  spanId: OtelId,
  parentSpanId: Schema.NullOr(OtelId),
  name: Schema.String,
  kind: SpanKind,
  startMs: UnixMs,
  durationMs: Schema.Finite.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  status: SpanStatus,
  statusMessage: Schema.NullOr(Schema.String),
  attributes: SpanAttributes,
  events: Schema.Array(SpanEvent),
});
export type Span = typeof Span.Type;

/** A stored span: `seq` is its place in arrival order, `attempt` the attempt that recorded it. */
export const RunSpan = Schema.Struct({
  runId: RunId,
  seq: Schema.Int,
  attempt: Schema.Int,
  ...Span.fields,
});
export type RunSpan = typeof RunSpan.Type;

export const RunSpanPage = Schema.Struct({
  spans: Schema.Array(RunSpan),
  lastSeq: Schema.Int,
  /** The run is finished and this page reaches its last span. */
  done: Schema.Boolean,
});
export type RunSpanPage = typeof RunSpanPage.Type;

export const DEFAULT_SPAN_PAGE_LIMIT = 200;
export const MAX_SPAN_PAGE_LIMIT = 500;

/** How many spans one page returns. */
export const SpanPageLimit = Schema.Int.pipe(
  Schema.check(Schema.isBetween({ minimum: 1, maximum: MAX_SPAN_PAGE_LIMIT })),
);

/** The last span already read; a page starts after it (0 = from the start). */
export const SpanCursor = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));
