/**
 * Decodes one line of the run's trace file (OTLP/JSON `TracesData`, the
 * OpenTelemetry file exporter's format) into the spans the server stores.
 * Any exporter may have written it, so everything but a span's ids is optional.
 */
import { Option, Schema } from "effect";
import type { Span, SpanAttributes, SpanKind, SpanStatus } from "../domain/Span.ts";
import { maskSecrets } from "./logShipper.ts";

/** int64 and fixed64 fields are strings in OTLP/JSON; some exporters write numbers. */
const Int64 = Schema.Union([Schema.String, Schema.Number]);

const optional = <S extends Schema.Constraint>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

const KeyValue = Schema.Struct({ key: Schema.String, value: optional(Schema.Unknown) });
type KeyValue = typeof KeyValue.Type;

const KeyValues = optional(Schema.Array(KeyValue));

const OtlpEvent = Schema.Struct({
  name: optional(Schema.String),
  timeUnixNano: optional(Int64),
  attributes: KeyValues,
});

const OtlpSpan = Schema.Struct({
  traceId: Schema.String.pipe(Schema.check(Schema.isBetweenLength(1, 64))),
  spanId: Schema.String.pipe(Schema.check(Schema.isBetweenLength(1, 64))),
  parentSpanId: optional(Schema.String.pipe(Schema.check(Schema.isMaxLength(64)))),
  name: optional(Schema.String),
  kind: optional(Schema.Unknown),
  startTimeUnixNano: Int64,
  endTimeUnixNano: Int64,
  attributes: KeyValues,
  events: optional(Schema.Array(OtlpEvent)),
  status: optional(
    Schema.Struct({ code: optional(Schema.Unknown), message: optional(Schema.String) }),
  ),
});
type OtlpSpan = typeof OtlpSpan.Type;

const TracesLine = Schema.fromJsonString(
  Schema.Struct({
    resourceSpans: Schema.Array(
      Schema.Struct({
        scopeSpans: optional(
          Schema.Array(Schema.Struct({ spans: optional(Schema.Array(OtlpSpan)) })),
        ),
      }),
    ),
  }),
);
const decodeLine = Schema.decodeUnknownOption(TracesLine);

/** OTLP's `AnyValue`: an object with the one field that is set. */
const AnyValue = Schema.Struct({
  stringValue: optional(Schema.String),
  boolValue: optional(Schema.Boolean),
  intValue: optional(Int64),
  doubleValue: optional(Int64),
  bytesValue: optional(Schema.String),
  arrayValue: optional(Schema.Struct({ values: optional(Schema.Array(Schema.Unknown)) })),
  kvlistValue: optional(Schema.Struct({ values: KeyValues })),
});
const decodeAnyValue = Schema.decodeUnknownOption(AnyValue);

/** A 64-bit integer as a JSON number while it is exact, else as its text; `NaN` and `Infinity` as text. */
const numberOf = (value: string | number): string | number => {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  return Number.isInteger(number) && !Number.isSafeInteger(number) ? String(value) : number;
};

const MAX_VALUE_DEPTH = 8;

/** The longest string a span keeps; the rest is cut. */
export const MAX_SPAN_TEXT_CHARS = 8_192;

/** The most JSON one span takes; over it the span loses its attributes and events. */
export const MAX_SPAN_JSON_CHARS = 32_768;

/**
 * What to mask in a trace: each secret, each line of one, and both as they read
 * inside a JSON string, since attributes carry messages and tool arguments as JSON.
 */
export const traceNeedles = (secrets: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(
    secrets
      .flatMap((secret) => [secret, ...secret.split(/\r?\n/)])
      .flatMap((needle) => [needle, JSON.stringify(needle).slice(1, -1)]),
  ),
];

/** Masked first, so a cut never leaves a part of a secret that no longer matches. */
const textOf = (text: string, secrets: ReadonlyArray<string>): string => {
  const masked = maskSecrets(text, secrets);
  return masked.length <= MAX_SPAN_TEXT_CHARS
    ? masked
    : `${masked.slice(0, MAX_SPAN_TEXT_CHARS).toWellFormed()}…`;
};

const valueOf = (value: unknown, secrets: ReadonlyArray<string>, depth: number): unknown => {
  const any = Option.getOrUndefined(decodeAnyValue(value));
  if (any === undefined || depth > MAX_VALUE_DEPTH) return null;
  const text = any.stringValue ?? any.bytesValue;
  if (text !== undefined && text !== null) return textOf(text, secrets);
  if (any.boolValue !== undefined && any.boolValue !== null) return any.boolValue;
  const number = any.intValue ?? any.doubleValue;
  if (number !== undefined && number !== null) {
    const read = numberOf(number);
    // A secret made of digits may come as a number.
    const masked = maskSecrets(String(read), secrets);
    return masked === String(read) ? read : masked;
  }
  if (any.arrayValue) {
    return (any.arrayValue.values ?? []).map((item) => valueOf(item, secrets, depth + 1));
  }
  return any.kvlistValue ? attributesOf(any.kvlistValue.values, secrets, depth + 1) : null;
};

function attributesOf(
  attributes: ReadonlyArray<KeyValue> | null | undefined,
  secrets: ReadonlyArray<string>,
  depth = 0,
): SpanAttributes {
  return Object.fromEntries(
    (attributes ?? []).map(({ key, value }) => [
      textOf(key, secrets),
      valueOf(value, secrets, depth),
    ]),
  );
}

const nanosOf = (value: string | number): bigint | undefined => {
  try {
    return BigInt(value);
  } catch {
    return undefined;
  }
};

/** Whole microseconds: what a double holds exactly of a Unix time in milliseconds. */
const millisOf = (nanos: bigint): number => Number(nanos / 1000n) / 1000;

/** The enum's number, or its name as some exporters write it. */
const KINDS: Readonly<Record<string, SpanKind>> = {
  "2": "server",
  "3": "client",
  "4": "producer",
  "5": "consumer",
  SPAN_KIND_SERVER: "server",
  SPAN_KIND_CLIENT: "client",
  SPAN_KIND_PRODUCER: "producer",
  SPAN_KIND_CONSUMER: "consumer",
};
const STATUSES: Readonly<Record<string, SpanStatus>> = {
  "1": "ok",
  "2": "error",
  STATUS_CODE_OK: "ok",
  STATUS_CODE_ERROR: "error",
};

const spanOf = (span: OtlpSpan, secrets: ReadonlyArray<string>): Span | undefined => {
  const start = nanosOf(span.startTimeUnixNano);
  const end = nanosOf(span.endTimeUnixNano);
  if (start === undefined || end === undefined) return undefined;
  const message = span.status?.message ?? "";
  const decoded: Span = {
    traceId: span.traceId,
    spanId: span.spanId,
    // A root's parent is absent, or "" as in the exporter's own examples.
    parentSpanId: span.parentSpanId ? span.parentSpanId : null,
    name: textOf(span.name ?? "", secrets),
    kind: KINDS[String(span.kind)] ?? "internal",
    startMs: millisOf(start),
    durationMs: end > start ? Number(end - start) / 1_000_000 : 0,
    status: STATUSES[String(span.status?.code)] ?? "unset",
    statusMessage: message === "" ? null : textOf(message, secrets),
    attributes: attributesOf(span.attributes, secrets),
    events: (span.events ?? []).map((event) => ({
      name: textOf(event.name ?? "", secrets),
      timeMs: millisOf(nanosOf(event.timeUnixNano ?? 0) ?? start),
      attributes: attributesOf(event.attributes, secrets),
    })),
  };
  return JSON.stringify(decoded).length <= MAX_SPAN_JSON_CHARS
    ? decoded
    : { ...decoded, attributes: { "auto.truncated": true }, events: [] };
};

/** The line's spans with `secrets` (see `traceNeedles`) masked, or `undefined` when it is not OTLP/JSON traces. */
export const spansOfLine = (
  line: string,
  secrets: ReadonlyArray<string>,
): ReadonlyArray<Span> | undefined => {
  const traces = Option.getOrUndefined(decodeLine(line));
  return traces?.resourceSpans
    .flatMap((resource) => resource.scopeSpans ?? [])
    .flatMap((scope) => scope.spans ?? [])
    .flatMap((span) => spanOf(span, secrets) ?? []);
};
