/**
 * `trace()`: spans for a plain Node or Bun workflow, without Effect in the
 * author's code. An Effect workflow uses `Effect.withSpan` under
 * `runWorkflow()` instead; both land in the run's trace file.
 */
import { Context, Effect, Exit, Option, Scope, Tracer } from "effect";
import { AsyncLocalStorage } from "node:async_hooks";
import { makeFileTracer, traceFileOf } from "./traceFile.ts";

/** Values a span attribute keeps as they are; anything else is written as text. */
export type SpanAttributes = Readonly<Record<string, unknown>>;

/** The span `trace()` hands to its function. */
export type TraceSpan = {
  readonly traceId: string;
  readonly spanId: string;
  readonly setAttributes: (attributes: SpanAttributes) => void;
  readonly addEvent: (name: string, attributes?: SpanAttributes) => void;
};

export type TraceOptions = {
  /** `client` for a call to another service, such as a model's API; default `internal`. */
  readonly kind?: Tracer.SpanKind;
  readonly attributes?: SpanAttributes;
  /** The environment to read `AUTO_TRACE_FILE` from (the process env by default). */
  readonly env?: Readonly<Record<string, string | undefined>>;
};

const SERVICE_NAME = "auto-workflow";

/** One tracer per trace file, for the life of the process: it holds no timer, socket or open file. */
const tracers = new Map<string, Tracer.Tracer>();

const tracerOf = (env: Readonly<Record<string, string | undefined>>): Tracer.Tracer | undefined => {
  const file = traceFileOf(env);
  if (file === undefined) return undefined;
  const existing = tracers.get(file);
  if (existing !== undefined) return existing;
  const tracer = Effect.runSync(
    makeFileTracer(file, {
      serviceName: SERVICE_NAME,
      attributes: { "auto.run_id": env.AUTO_RUN_ID, "auto.attempt": env.AUTO_ATTEMPT },
    }).pipe(Effect.provideService(Scope.Scope, Scope.makeUnsafe())),
  );
  tracers.set(file, tracer);
  return tracer;
};

/** The span the current async call chain runs in. */
const currentSpan = new AsyncLocalStorage<Tracer.Span>();

const nowNanos = (): bigint =>
  BigInt(Math.round((performance.timeOrigin + performance.now()) * 1000)) * 1000n;

const setAttributes = (span: Tracer.Span, attributes: SpanAttributes): void => {
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined) span.attribute(key, value);
  }
};

const untraced: TraceSpan = {
  traceId: "",
  spanId: "",
  setAttributes: () => undefined,
  addEvent: () => undefined,
};

type TraceRun<A> = (span: TraceSpan) => A | Promise<A>;

/**
 * Runs `fn` inside a span and returns its result: a child of the `trace()` or
 * `step()` it is called in, ended when `fn` settles, with the error when it
 * throws. Outside auto (no `AUTO_TRACE_FILE`) it only runs `fn`.
 *
 * ```ts
 * const files = await trace("list files", async (span) => {
 *   const files = await readdir(".");
 *   span.setAttributes({ count: files.length });
 *   return files;
 * });
 * ```
 */
export function trace<A>(name: string, fn: TraceRun<A>): Promise<A>;
export function trace<A>(name: string, options: TraceOptions, fn: TraceRun<A>): Promise<A>;
export async function trace<A>(
  name: string,
  optionsOrFn: TraceOptions | TraceRun<A>,
  maybeFn?: TraceRun<A>,
): Promise<A> {
  const options = typeof optionsOrFn === "function" ? {} : optionsOrFn;
  const fn = typeof optionsOrFn === "function" ? optionsOrFn : maybeFn;
  if (fn === undefined) throw new TypeError(`trace "${name}": missing the function to run`);

  const tracer = tracerOf(options.env ?? process.env);
  if (tracer === undefined) return await fn(untraced);

  const parent = Option.fromNullishOr(currentSpan.getStore());
  const span = tracer.span({
    name,
    parent,
    annotations: Context.empty(),
    links: [],
    startTime: nowNanos(),
    kind: options.kind ?? "internal",
    root: Option.isNone(parent),
    sampled: true,
  });
  setAttributes(span, options.attributes ?? {});
  const handle: TraceSpan = {
    traceId: span.traceId,
    spanId: span.spanId,
    setAttributes: (attributes) => setAttributes(span, attributes),
    addEvent: (event, attributes) => span.event(event, nowNanos(), attributes),
  };
  try {
    const value = await currentSpan.run(span, () => fn(handle));
    span.end(nowNanos(), Exit.succeed(value));
    return value;
  } catch (error) {
    span.end(nowNanos(), Exit.fail(error));
    throw error;
  }
}
