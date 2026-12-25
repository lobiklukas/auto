/**
 * The Effect runner of `@auto/sdk`: `runWorkflow()` runs an Effect program with
 * the run context as the `WorkflowContext` service, an `HttpClient` over
 * `fetch`, an `auto.workflow` root span, its spans in the run's trace, and Effect's
 * traces, metrics and logs exported over OTLP when the standard `OTEL_*`
 * variables ask for it.
 */
import { Cause, ConfigProvider, Effect, Exit, Layer, Schema, Scope } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import { Otlp, OtlpExporter, OtlpSerialization } from "effect/observability";
import { resolve } from "node:path";
import {
  asStepError,
  codecOf,
  failureMessage,
  saveAndLoad,
  type SdkSchema,
  type StepError,
} from "./journal.ts";
import { runContext, WorkflowContext, type RunContext } from "./run.ts";
import { traceFileLayer, traceFileOf } from "./traceFile.ts";

export { WorkflowContext } from "./run.ts";

export type WorkflowOptions<A = unknown> = {
  /**
   * The environment to read the `AUTO_*` and `OTEL_*` variables from and the
   * program's `ConfigProvider` (the process env by default).
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * Record the spans in the run's trace (`AUTO_TRACE_FILE`), and export Effect's
   * telemetry over OTLP when `OTEL_*` configures a collector; default `true`.
   */
  readonly openTelemetry?: boolean;
  /**
   * The OTLP `service.name`; defaults to `OTEL_SERVICE_NAME`, then
   * `"auto-workflow"`. Overrides `OTEL_RESOURCE_ATTRIBUTES`' `service.name`.
   */
  readonly serviceName?: string;
  /** Encodes the result to `$AUTO_STATE_DIR/result.json` and decodes it back; default: plain JSON. */
  readonly resultSchema?: SdkSchema<A>;
};

const DEFAULT_SERVICE_NAME = "auto-workflow";

/** How long a flush may wait: long enough for a collector, bounded so a hung one cannot stall a run. */
const FLUSH_TIMEOUT = "3 seconds";

const RESULT_SUBJECT = "workflow result";

const describeCause = (cause: Cause.Cause<unknown>): string => failureMessage(Cause.squash(cause));

/** Writes the workflow's returned value to `$AUTO_STATE_DIR/result.json`, unless it is `undefined`. */
const writeResult = <A>(
  stateDir: string,
  value: A,
  schema: SdkSchema<A> | undefined,
): Effect.Effect<A, StepError> => {
  if (value === undefined) return Effect.succeed(value);
  return Effect.tryPromise({
    try: async () => {
      const file = resolve(stateDir, "result.json");
      if (schema === undefined) {
        await saveAndLoad(RESULT_SUBJECT, file, codecOf(Schema.Unknown), value);
        return value;
      }
      return await saveAndLoad(RESULT_SUBJECT, file, codecOf(schema), value);
    },
    catch: asStepError,
  });
};

/**
 * Builds an OTLP layer, falling back to the no-op `fallback` layer when its
 * build fails (a malformed `OTEL_*` tuning variable dies inside
 * `Otlp.layerFromConfig`): a telemetry misconfiguration disables export, never
 * fails the workflow. The built layer's scope stays open until the enclosing
 * layer's scope closes.
 */
const withTelemetryFallback = <Services>(
  otel: Layer.Layer<OtlpExporter.Flusher | Services, never, never>,
  fallback: Layer.Layer<OtlpExporter.Flusher | Services, never, never>,
): Layer.Layer<OtlpExporter.Flusher | Services, never, never> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const parent = yield* Scope.Scope;
      const attemptScope = yield* Scope.fork(parent);
      const attempt = yield* Layer.buildWithScope(otel, attemptScope).pipe(Effect.exit);
      if (Exit.isSuccess(attempt)) return Layer.succeedContext(attempt.value);
      yield* Scope.close(attemptScope, Exit.void);
      const reason = describeCause(attempt.cause).replace(/\s+/g, " ");
      yield* Effect.logWarning(`auto: OTLP export disabled: ${reason}`);
      const fallbackScope = yield* Scope.fork(parent);
      return Layer.succeedContext(yield* Layer.buildWithScope(fallback, fallbackScope));
    }),
  );

/**
 * Runs an Effect workflow as the workflow's main program: decodes the run
 * context (rejecting with `RunContextError` when the `AUTO_*` variables are
 * missing or malformed), provides `WorkflowContext` and `HttpClient`, wraps the
 * program in an `auto.workflow` root span, records every span in the run's trace
 * (`AUTO_TRACE_FILE`, shown by auto), exports traces/metrics/logs over OTLP
 * when `OTEL_*` configures a collector, flushes the exporters (bounded,
 * 3 s) before settling and writes the returned value to
 * `$AUTO_STATE_DIR/result.json` unless it is `undefined`. A failure is logged,
 * flushed and rejects the promise.
 *
 * OTLP export goes straight from the workflow process to the collector and
 * bypasses the worker's log secret masking: do not log secrets.
 */
export async function runWorkflow<A, E>(
  program: Effect.Effect<A, E, WorkflowContext | HttpClient.HttpClient>,
  options?: WorkflowOptions<A>,
): Promise<A> {
  const env = options?.env ?? process.env;
  const context = runContext({ env });
  const configuredName = options?.serviceName ?? env.OTEL_SERVICE_NAME;
  const serviceName =
    configuredName === undefined || configuredName.trim() === ""
      ? DEFAULT_SERVICE_NAME
      : configuredName;
  const attributes = {
    "auto.run_id": context.runId,
    "auto.automation_id": context.automationId,
    "auto.automation_name": context.automationName,
    "auto.attempt": context.attempt,
  };
  const spanName =
    context.automationName === "" ? "auto.workflow" : `auto.workflow ${context.automationName}`;

  const dependencies = Layer.mergeAll(
    FetchHttpClient.layer,
    ConfigProvider.layer(ConfigProvider.fromEnvRecord({ ...env })),
  );
  const traceFile = options?.openTelemetry === false ? undefined : traceFileOf(env);
  const collector =
    options?.openTelemetry === false
      ? Layer.mergeAll(dependencies, OtlpExporter.layerFlusher)
      : withTelemetryFallback(
          Layer.provideMerge(
            Otlp.layerFromConfig({ resource: { serviceName, attributes } }),
            Layer.mergeAll(OtlpSerialization.layerJson, dependencies),
          ),
          Layer.mergeAll(dependencies, OtlpExporter.layerFlusher),
        );
  const telemetry =
    traceFile === undefined
      ? collector
      : Layer.provideMerge(traceFileLayer(traceFile, { serviceName, attributes }), collector);
  const layer = Layer.mergeAll(Layer.succeed(WorkflowContext, context), telemetry);

  const flush = Effect.gen(function* () {
    const flusher = yield* OtlpExporter.Flusher;
    yield* flusher.flush.pipe(Effect.timeoutOption(FLUSH_TIMEOUT));
  }).pipe(Effect.asVoid);

  const body = Effect.gen(function* () {
    const value = yield* program;
    return yield* writeResult(context.stateDir, value, options?.resultSchema);
  }).pipe(
    Effect.tapCause((cause) => Effect.logError(`auto: workflow failed: ${describeCause(cause)}`)),
    Effect.withSpan(spanName, { attributes }),
  );

  const run = body.pipe(
    Effect.onExit(() => flush),
    Effect.provide(layer),
  );

  return await Effect.runPromise(run);
}
