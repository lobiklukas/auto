/**
 * The run's trace file: a `Tracer` that appends every ended span to
 * `$AUTO_TRACE_FILE` as one line of OTLP/JSON (the OpenTelemetry file
 * exporter's format), where the auto worker reads it. The encoding is Effect's
 * own `OtlpTracer`; only its transport is replaced. Each line is written
 * synchronously when its span ends, so a crash or `process.exit` loses nothing
 * that had ended.
 */
import { ConfigProvider, Effect, Layer, Tracer } from "effect";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { OtlpExporter, OtlpSerialization, OtlpTracer } from "effect/observability";
import { appendFileSync } from "node:fs";
import { failureMessage } from "./journal.ts";

export type TraceResource = {
  readonly serviceName: string;
  readonly attributes: Readonly<Record<string, unknown>>;
};

/** The trace file `env` names, unless it is unset or blank (not under auto, or an older worker). */
export const traceFileOf = (
  env: Readonly<Record<string, string | undefined>>,
): string | undefined => {
  const file = env.AUTO_TRACE_FILE;
  return file === undefined || file.trim() === "" ? undefined : file;
};

/** Appends lines to `file`; the first failure is reported on stderr and ends the trace, not the workflow. */
const lineAppender = (file: string) => {
  let failed = false;
  return (line: string): void => {
    if (failed) return;
    try {
      appendFileSync(file, `${line}\n`);
    } catch (error) {
      failed = true;
      console.warn(`auto: tracing disabled: could not write ${file}: ${failureMessage(error)}`);
    }
  };
};

/** `OtlpSerialization` whose trace batches are appended as they are serialized. */
const appendingSerialization = (file: string) =>
  Layer.effect(
    OtlpSerialization.OtlpSerialization,
    Effect.gen(function* () {
      const json = yield* OtlpSerialization.OtlpSerialization;
      const append = lineAppender(file);
      const decoder = new TextDecoder();
      return OtlpSerialization.OtlpSerialization.of({
        ...json,
        traces: (data): HttpBody.HttpBody => {
          const body = json.traces(data);
          if (body._tag === "Uint8Array") append(decoder.decode(body.body));
          return body;
        },
      });
    }),
  ).pipe(Layer.provide(OtlpSerialization.layerJson));

/** The exporter's request goes nowhere: the span is already in the file. */
const discardingClient = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }))),
  ),
);

/** A tracer that writes to `file`; it lives as long as its scope. */
export const makeFileTracer = (file: string, resource: TraceResource) =>
  OtlpTracer.make({
    url: "http://auto.invalid/v1/traces",
    resource,
    // One span per batch and no limit in flight: ending a span serializes it at once.
    maxBatchSize: 1,
    concurrency: "unbounded",
    exportInterval: "Infinity",
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        appendingSerialization(file),
        discardingClient,
        OtlpExporter.layerFlusher,
        // The `OTEL_*` variables configure the collector's exporter, not this file.
        ConfigProvider.layer(ConfigProvider.fromEnvRecord({})),
      ),
    ),
  );

/** A span recorded by two tracers under the first one's ids. */
class TeeSpan implements Tracer.Span {
  readonly _tag = "Span";
  private readonly primary: Tracer.Span;
  private readonly copy: Tracer.Span;

  constructor(primary: Tracer.Span, copy: Tracer.Span) {
    this.primary = primary;
    this.copy = copy;
  }

  get name() {
    return this.primary.name;
  }
  get spanId() {
    return this.primary.spanId;
  }
  get traceId() {
    return this.primary.traceId;
  }
  get parent() {
    return this.primary.parent;
  }
  get annotations() {
    return this.primary.annotations;
  }
  get status() {
    return this.primary.status;
  }
  get attributes() {
    return this.primary.attributes;
  }
  get links() {
    return this.primary.links;
  }
  get sampled() {
    return this.primary.sampled;
  }
  get kind() {
    return this.primary.kind;
  }

  end(...args: Parameters<Tracer.Span["end"]>): void {
    this.primary.end(...args);
    this.copy.end(...args);
  }
  attribute(...args: Parameters<Tracer.Span["attribute"]>): void {
    this.primary.attribute(...args);
    this.copy.attribute(...args);
  }
  event(...args: Parameters<Tracer.Span["event"]>): void {
    this.primary.event(...args);
    this.copy.event(...args);
  }
  addLinks(...args: Parameters<Tracer.Span["addLinks"]>): void {
    this.primary.addLinks(...args);
    this.copy.addLinks(...args);
  }
}

/** Records what `collector` samples in `file` too, under the same trace and span ids. */
const teeTracer = (collector: Tracer.Tracer, file: Tracer.Tracer): Tracer.Tracer =>
  Tracer.make({
    ...(collector.context === undefined ? {} : { context: collector.context }),
    span: (options) => {
      const primary = collector.span(options);
      if (!primary.sampled) return primary;
      // Each span keeps its own links: both push to the array they are given.
      const copy = file.span({ ...options, links: [...options.links] });
      Object.defineProperties(copy, {
        traceId: { value: primary.traceId },
        spanId: { value: primary.spanId },
      });
      return new TeeSpan(primary, copy);
    },
  });

/**
 * Traces to `file`, and to the tracer already in context (a collector's) when
 * there is one.
 */
export const traceFileLayer = (file: string, resource: TraceResource): Layer.Layer<never> =>
  Layer.effect(
    Tracer.Tracer,
    Effect.gen(function* () {
      const current = yield* Tracer.Tracer;
      const tracer = yield* makeFileTracer(file, resource);
      return current === Tracer.nativeTracer ? tracer : teeTracer(current, tracer);
    }),
  );
