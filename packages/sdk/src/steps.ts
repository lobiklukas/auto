/**
 * `step()`: a durable checkpoint for a workflow. The first attempt runs the
 * function and saves its JSON result under `$AUTO_STATE_DIR/steps/<name>.json`;
 * a later call for that name (a resumed attempt of the same run) returns the
 * saved result without running the function again.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Result, Schema } from "effect";

export class StepError extends Schema.TaggedError<StepError>()("StepError", {
  message: Schema.String,
}) {}

/** A step's name: the `<name>` of `steps/<name>.json`, never a path. */
export const StepName = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/, {
      message:
        'a step name is letters, digits, ".", "_" or "-", starting with a letter or digit, at most 120 characters',
    }),
  ),
);
export type StepName = typeof StepName.Type;

/** Where `step()` keeps its journal. */
export type StepOptions = {
  /** The run's durable state dir; defaults to `AUTO_STATE_DIR` in `env`. */
  readonly stateDir?: string;
  /** The environment to read `AUTO_STATE_DIR` from (the process env by default). */
  readonly env?: Readonly<Record<string, string | undefined>>;
};

/** A schema that decodes and encodes without services: what `step()` can use as its codec. */
type StepSchema = Schema.ConstraintCodec<unknown, unknown, never, never>;

/** The schema's canonical JSON codec: a JSON string in, the schema's decoded type out (and back). */
type StepJsonCodec<A> = Schema.ConstraintCodec<A, string, never, never>;

type StepRun = () => unknown | Promise<unknown>;

const isStepRun = (value: unknown): value is StepRun => typeof value === "function";

/** Schemas are callable too, so tell them apart by their protocol, not by `typeof`. */
const isSchema = (value: unknown): value is StepSchema => Schema.isSchema(value);

const isStepOptions = (value: unknown): value is StepOptions =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Step promises in flight in this process, by step file: concurrent calls share one run. */
const inFlight = new Map<string, Promise<unknown>>();

const failureMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isMissingFile = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

const decode = <A>(what: string, schema: Schema.ConstraintDecoder<A>, input: unknown): A => {
  const result = Schema.decodeUnknownResult(schema, { errors: "all" })(input);
  if (Result.isFailure(result)) {
    throw new StepError({ message: `invalid ${what}: ${result.failure.message}` });
  }
  return result.success;
};

const codecOf = <A>(schema: Schema.ConstraintCodec<A, unknown, never, never>): StepJsonCodec<A> =>
  Schema.fromJsonString(Schema.toCodecJson(schema));

const decodeJson = <A>(
  stepName: string,
  file: string,
  codec: StepJsonCodec<A>,
  json: string,
): A => {
  const result = Schema.decodeUnknownResult(codec, { errors: "all" })(json);
  if (Result.isFailure(result)) {
    throw new StepError({
      message: `step "${stepName}": saved value in ${file} is invalid: ${result.failure.message}`,
    });
  }
  return result.success;
};

const encodeJson = (
  stepName: string,
  file: string,
  codec: StepJsonCodec<unknown>,
  value: unknown,
): string => {
  const result = Schema.encodeUnknownResult(codec, { errors: "all" })(value);
  if (Result.isFailure(result)) {
    throw new StepError({
      message: `step "${stepName}": result is not JSON-serialisable for ${file}: ${result.failure.message}`,
    });
  }
  return result.success;
};

const stateDirOf = (stepName: string, options: StepOptions | undefined): string => {
  const stateDir = options?.stateDir ?? (options?.env ?? process.env).AUTO_STATE_DIR;
  if (stateDir === undefined) {
    throw new StepError({
      message: `step "${stepName}": AUTO_STATE_DIR is not set; run under auto or pass stateDir`,
    });
  }
  if (stateDir.trim() === "") {
    throw new StepError({
      message: `step "${stepName}": the state dir is blank; set AUTO_STATE_DIR or pass a non-empty stateDir`,
    });
  }
  return stateDir;
};

const optionsOf = (stepName: string, value: unknown): StepOptions | undefined => {
  if (value === undefined) return undefined;
  if (isStepOptions(value)) return value;
  throw new StepError({ message: `step "${stepName}": options must be an object` });
};

const readSaved = async (stepName: string, file: string): Promise<string | undefined> => {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw new StepError({
      message: `step "${stepName}": could not read ${file}: ${failureMessage(error)}`,
    });
  }
};

/** Writes `json` through a unique partial file and renames it into place. */
const writeSaved = async (stepName: string, file: string, json: string): Promise<void> => {
  const partial = `${file}.${process.pid}.${randomUUID()}.partial`;
  try {
    await mkdir(dirname(file), { recursive: true });
  } catch (error) {
    throw new StepError({
      message: `step "${stepName}": could not create the directory for ${file}: ${failureMessage(error)}`,
    });
  }
  try {
    await writeFile(partial, json, "utf8");
    await rename(partial, file);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw new StepError({
      message: `step "${stepName}": could not write ${file}: ${failureMessage(error)}`,
    });
  }
};

const performStep = async (
  stepName: string,
  schema: StepSchema | undefined,
  run: StepRun,
  file: string,
): Promise<unknown> => {
  const codec = codecOf(schema ?? Schema.Unknown);
  const cached = await readSaved(stepName, file);
  if (cached !== undefined) return decodeJson(stepName, file, codec, cached);

  const value = await run();
  const json = encodeJson(stepName, file, codec, value);
  await writeSaved(stepName, file, json);
  return decodeJson(stepName, file, codec, json);
};

const runStep = (
  stepName: string,
  schema: StepSchema | undefined,
  run: StepRun,
  options: StepOptions | undefined,
): Promise<unknown> => {
  const file = resolve(stateDirOf(stepName, options), "steps", `${stepName}.json`);
  const pending = inFlight.get(file);
  if (pending !== undefined) return pending;
  const promise = performStep(stepName, schema, run, file).finally(() => {
    inFlight.delete(file);
  });
  inFlight.set(file, promise);
  return promise;
};

/**
 * Runs `run` once per run under `name` and returns the schema's decoded value:
 * `run`'s result is encoded to the schema's JSON form and saved in
 * `<stateDir>/steps/<name>.json`, and both the first call and a resumed call
 * decode that JSON with `schema`, so they return the identical value. Throws
 * `StepError` when the name, state dir, saved file or result is unusable.
 */
export function step<A>(
  name: string,
  schema: Schema.ConstraintCodec<A, unknown, never, never>,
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
  schemaOrRun: StepSchema | StepRun,
  runOrOptions?: StepRun | StepOptions,
  options?: StepOptions,
): Promise<unknown> {
  const stepName = decode(`step name "${name}"`, StepName, name);
  if (isSchema(schemaOrRun)) {
    if (!isStepRun(runOrOptions)) {
      throw new StepError({ message: `step "${stepName}": missing the function to run` });
    }
    return runStep(stepName, schemaOrRun, runOrOptions, optionsOf(stepName, options));
  }
  if (typeof runOrOptions === "function") {
    throw new StepError({
      message: `step "${stepName}": the schema must come before the function to run`,
    });
  }
  if (!isStepRun(schemaOrRun)) {
    throw new StepError({ message: `step "${stepName}": missing the function to run` });
  }
  return runStep(stepName, undefined, schemaOrRun, optionsOf(stepName, runOrOptions));
}
