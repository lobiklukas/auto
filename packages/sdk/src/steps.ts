/**
 * `step()` and `stepEffect()`: durable checkpoints for a workflow. The first
 * attempt runs the work and saves its JSON result under
 * `$AUTO_STATE_DIR/steps/<name>.json`; a later call for that name (a resumed
 * attempt of the same run) returns the saved result without running the work
 * again, and concurrent calls for the same step share the first run.
 */
import { Deferred, Effect, Exit, Option, Schema } from "effect";
import {
  asStepError,
  codecOf,
  decode,
  decodeJson,
  isSchema,
  optionsOf,
  readSaved,
  saveAndLoad,
  StepError,
  StepName,
  stepFile,
  stepSubject,
  stateDirOf,
  validateStateDir,
  type JsonCodec,
  type SdkSchema,
  type StepOptions,
} from "./journal.ts";
import { WorkflowContext } from "./run.ts";
import { trace, type TraceSpan } from "./trace.ts";

export { StepError, StepName, type StepOptions } from "./journal.ts";

type StepRun = () => unknown | Promise<unknown>;

const isStepRun = (value: unknown): value is StepRun => typeof value === "function";

/** Step promises in flight in this process, by step file: concurrent calls share one run. */
const inFlight = new Map<string, Promise<unknown>>();

const performStep = async (
  stepName: string,
  schema: SdkSchema | undefined,
  run: StepRun,
  file: string,
  span: TraceSpan,
): Promise<unknown> => {
  const subject = stepSubject(stepName);
  const codec = codecOf(schema ?? Schema.Unknown);
  const cached = await readSaved(subject, file);
  span.setAttributes({ "auto.step.cached": cached !== undefined });
  if (cached !== undefined) return decodeJson(subject, file, codec, cached);
  return saveAndLoad(subject, file, codec, await run());
};

const runStep = (
  stepName: string,
  schema: SdkSchema | undefined,
  run: StepRun,
  options: StepOptions | undefined,
): Promise<unknown> => {
  const file = stepFile(stepName, stateDirOf(stepSubject(stepName), options));
  const pending = inFlight.get(file);
  if (pending !== undefined) return pending;
  const promise = trace(
    `auto.step.${stepName}`,
    { attributes: { "auto.step": stepName }, env: options?.env ?? process.env },
    (span) => performStep(stepName, schema, run, file, span),
  ).finally(() => {
    inFlight.delete(file);
  });
  inFlight.set(file, promise);
  return promise;
};

/**
 * Runs `run` once per run under `name` and returns the schema's decoded value:
 * `run`'s result is encoded to the schema's JSON form and saved in
 * `<stateDir>/steps/<name>.json`, and both the first call and a resumed call
 * decode that JSON with `schema`, so they return the identical value. It is an
 * `auto.step.<name>` span in the run's trace. Throws
 * `StepError` when the name, state dir, saved file or result is unusable.
 */
export function step<A>(
  name: string,
  schema: SdkSchema<A>,
  run: () => A | Promise<A>,
  options?: StepOptions,
): Promise<A>;

/**
 * Runs `run` once per run under `name` and returns the saved JSON value on
 * both the first call and a resumed call. Without a schema the value is
 * unvalidated JSON: `undefined`, `Date`, non-finite numbers and functions are
 * not JSON and throw `StepError`; the schema overload encodes and decodes the
 * schema's type instead.
 */
export function step(
  name: string,
  run: () => unknown | Promise<unknown>,
  options?: StepOptions,
): Promise<unknown>;

export async function step(
  name: string,
  schemaOrRun: SdkSchema | StepRun,
  runOrOptions?: StepRun | StepOptions,
  options?: StepOptions,
): Promise<unknown> {
  const stepName = decode(`step name "${name}"`, StepName, name);
  const subject = stepSubject(stepName);
  if (isSchema(schemaOrRun)) {
    if (!isStepRun(runOrOptions)) {
      throw new StepError({ message: `${subject}: missing the function to run` });
    }
    return runStep(stepName, schemaOrRun, runOrOptions, optionsOf(subject, options));
  }
  if (typeof runOrOptions === "function") {
    throw new StepError({
      message: `${subject}: the schema must come before the function to run`,
    });
  }
  if (!isStepRun(schemaOrRun)) {
    throw new StepError({ message: `${subject}: missing the function to run` });
  }
  return runStep(stepName, undefined, schemaOrRun, optionsOf(subject, runOrOptions));
}

/** A step invocation's Effect, before its schema and services are checked. */
type StepRunEffect = Effect.Effect<unknown, unknown, unknown>;

/** Step effects in flight in this process, by step file: concurrent calls share the first run's exit. */
const stepRuns = new Map<string, Deferred.Deferred<Exit.Exit<unknown, unknown>, never>>();

const attempt = <A>(f: () => A): Effect.Effect<A, StepError> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(f());
    } catch (error) {
      return Effect.fail(asStepError(error));
    }
  });

const attemptPromise = <A>(f: () => Promise<A>): Effect.Effect<A, StepError> =>
  Effect.tryPromise({ try: f, catch: asStepError });

type ParsedStepEffect = {
  readonly stepName: string;
  readonly codec: JsonCodec<unknown>;
  readonly effect: StepRunEffect;
  readonly options: StepOptions | undefined;
};

const parseStepEffect = (
  name: string,
  schemaOrEffect: SdkSchema | StepRunEffect,
  effectOrOptions: StepRunEffect | StepOptions | undefined,
  options: StepOptions | undefined,
): ParsedStepEffect => {
  const stepName = decode(`step name "${name}"`, StepName, name);
  const subject = stepSubject(stepName);
  if (isSchema(schemaOrEffect)) {
    if (!Effect.isEffect(effectOrOptions)) {
      throw new StepError({ message: `${subject}: missing the effect to run` });
    }
    return {
      stepName,
      codec: codecOf(schemaOrEffect),
      effect: effectOrOptions,
      options: optionsOf(subject, options),
    };
  }
  if (Effect.isEffect(effectOrOptions)) {
    throw new StepError({ message: `${subject}: the schema must come before the effect to run` });
  }
  if (!Effect.isEffect(schemaOrEffect)) {
    throw new StepError({ message: `${subject}: missing the effect to run` });
  }
  return {
    stepName,
    codec: codecOf(Schema.Unknown),
    effect: schemaOrEffect,
    options: optionsOf(subject, effectOrOptions),
  };
};

/**
 * The state dir `stepEffect()` uses: `options.stateDir`, then
 * `options.env.AUTO_STATE_DIR`, then the `WorkflowContext` the workflow runs
 * under, then `process.env.AUTO_STATE_DIR`.
 */
const stateDirOfEffect = (
  subject: string,
  options: StepOptions | undefined,
): Effect.Effect<string, StepError> =>
  Effect.gen(function* () {
    const explicit = options?.stateDir ?? options?.env?.AUTO_STATE_DIR;
    if (explicit !== undefined) return yield* attempt(() => validateStateDir(subject, explicit));
    const context = yield* Effect.serviceOption(WorkflowContext);
    if (Option.isSome(context)) {
      return yield* attempt(() => validateStateDir(subject, context.value.stateDir));
    }
    return yield* attempt(() => validateStateDir(subject, process.env.AUTO_STATE_DIR));
  });

const runStepEffectOnce = (
  stepName: string,
  file: string,
  codec: JsonCodec<unknown>,
  effect: StepRunEffect,
): Effect.Effect<unknown, unknown, unknown> => {
  const subject = stepSubject(stepName);
  return Effect.gen(function* () {
    const cached = yield* attemptPromise(() => readSaved(subject, file));
    if (cached !== undefined) {
      yield* Effect.annotateCurrentSpan({ "auto.step.cached": true });
      return yield* attempt(() => decodeJson(subject, file, codec, cached));
    }
    yield* Effect.annotateCurrentSpan({ "auto.step.cached": false });
    const value = yield* effect;
    return yield* attemptPromise(() => saveAndLoad(subject, file, codec, value));
  });
};

const sharedStepEffect = (
  file: string,
  run: () => Effect.Effect<unknown, unknown, unknown>,
): Effect.Effect<unknown, unknown, unknown> =>
  Effect.suspend(() => {
    const pending = stepRuns.get(file);
    if (pending !== undefined) {
      return Deferred.await(pending).pipe(Effect.flatMap((exit) => exit));
    }
    const latch = Deferred.makeUnsafe<Exit.Exit<unknown, unknown>, never>();
    stepRuns.set(file, latch);
    return run().pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          stepRuns.delete(file);
          Deferred.doneUnsafe(latch, Effect.succeed(exit));
        }),
      ),
    );
  });

/**
 * `step()` for an Effect workflow: runs `effect` once per run under `name`,
 * encodes its result to the schema's JSON form (plain JSON without a schema)
 * and saves it in `<stateDir>/steps/<name>.json`; a resumed call returns the
 * saved value without running the effect again, and concurrent calls for the
 * same name share the first run's outcome (success or failure). Each step is
 * an `auto.step.<name>` span with the `auto.step` and `auto.step.cached`
 * attributes. The state dir is `options.stateDir`, `options.env.AUTO_STATE_DIR`,
 * the run's `WorkflowContext.stateDir`, then `process.env.AUTO_STATE_DIR`.
 * Fails with `StepError` on a bad name, missing or blank state dir,
 * file-system, schema or non-JSON failure; the effect's own failure propagates
 * and writes nothing.
 */
export function stepEffect<A, E, R>(
  name: string,
  schema: SdkSchema<A>,
  effect: Effect.Effect<A, E, R>,
  options?: StepOptions,
): Effect.Effect<A, E | StepError, R>;
export function stepEffect<A, E, R>(
  name: string,
  effect: Effect.Effect<A, E, R>,
  options?: StepOptions,
): Effect.Effect<A, E | StepError, R>;
export function stepEffect(
  name: string,
  schemaOrEffect: SdkSchema | StepRunEffect,
  effectOrOptions?: StepRunEffect | StepOptions,
  options?: StepOptions,
): Effect.Effect<unknown, unknown, unknown> {
  return Effect.suspend(() => {
    let step: ParsedStepEffect;
    try {
      step = parseStepEffect(name, schemaOrEffect, effectOrOptions, options);
    } catch (error) {
      return Effect.fail(asStepError(error));
    }
    const { stepName, codec, effect, options: stepOptions } = step;
    return stateDirOfEffect(stepSubject(stepName), stepOptions).pipe(
      Effect.map((stateDir) => stepFile(stepName, stateDir)),
      Effect.flatMap((file) =>
        sharedStepEffect(file, () => runStepEffectOnce(stepName, file, codec, effect)).pipe(
          Effect.withSpan(`auto.step.${stepName}`, {
            attributes: { "auto.step": stepName },
          }),
        ),
      ),
    );
  });
}
