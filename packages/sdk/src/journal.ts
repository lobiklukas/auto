/**
 * The journal shared by `step()`, `stepEffect()` and the workflow result: step
 * names, the JSON codec of saved values, state-dir resolution and the atomic
 * write of `steps/<name>.json` and `result.json`.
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

/** Where a step keeps its journal. */
export type StepOptions = {
  /** The run's durable state dir; defaults to `AUTO_STATE_DIR` in `env` or the run context. */
  readonly stateDir?: string;
  /** The environment to read `AUTO_STATE_DIR` from (the process env by default). */
  readonly env?: Readonly<Record<string, string | undefined>>;
};

/** A schema that decodes and encodes without services: a step's or a result's codec. */
export type SdkSchema<A = unknown> = Schema.ConstraintCodec<A, unknown, never, never>;

/** The schema's canonical JSON codec: a JSON string in, the schema's decoded type out (and back). */
export type JsonCodec<A> = Schema.ConstraintCodec<A, string, never, never>;

/** How a step's errors name it, e.g. `step "triage"`. */
export const stepSubject = (stepName: string): string => `step "${stepName}"`;

export const failureMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const asStepError = (error: unknown): StepError =>
  error instanceof StepError ? error : new StepError({ message: failureMessage(error) });

const isMissingFile = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

/** Schemas are callable too, so tell them apart by their protocol, not by `typeof`. */
export const isSchema = (value: unknown): value is SdkSchema => Schema.isSchema(value);

const isStepOptions = (value: unknown): value is StepOptions =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const decode = <A>(what: string, schema: Schema.ConstraintDecoder<A>, input: unknown): A => {
  const result = Schema.decodeUnknownResult(schema, { errors: "all" })(input);
  if (Result.isFailure(result)) {
    throw new StepError({ message: `invalid ${what}: ${result.failure.message}` });
  }
  return result.success;
};

export const optionsOf = (subject: string, value: unknown): StepOptions | undefined => {
  if (value === undefined) return undefined;
  if (isStepOptions(value)) return value;
  throw new StepError({ message: `${subject}: options must be an object` });
};

export const codecOf = <A>(schema: SdkSchema<A>): JsonCodec<A> =>
  Schema.fromJsonString(Schema.toCodecJson(schema));

export const decodeJson = <A>(
  subject: string,
  file: string,
  codec: JsonCodec<A>,
  json: string,
): A => {
  const result = Schema.decodeUnknownResult(codec, { errors: "all" })(json);
  if (Result.isFailure(result)) {
    throw new StepError({
      message: `${subject}: saved value in ${file} is invalid: ${result.failure.message}`,
    });
  }
  return result.success;
};

export const encodeJson = (
  subject: string,
  file: string,
  codec: JsonCodec<unknown>,
  value: unknown,
): string => {
  const result = Schema.encodeUnknownResult(codec, { errors: "all" })(value);
  if (Result.isFailure(result)) {
    throw new StepError({
      message: `${subject}: result is not JSON-serialisable for ${file}: ${result.failure.message}`,
    });
  }
  return result.success;
};

export const validateStateDir = (subject: string, stateDir: string | undefined): string => {
  if (stateDir === undefined) {
    throw new StepError({
      message: `${subject}: AUTO_STATE_DIR is not set; run under auto or pass stateDir`,
    });
  }
  if (stateDir.trim() === "") {
    throw new StepError({
      message: `${subject}: the state dir is blank; set AUTO_STATE_DIR or pass a non-empty stateDir`,
    });
  }
  return stateDir;
};

/** The state dir `step()` uses: `options`, then `process.env.AUTO_STATE_DIR`. */
export const stateDirOf = (subject: string, options: StepOptions | undefined): string =>
  validateStateDir(subject, options?.stateDir ?? (options?.env ?? process.env).AUTO_STATE_DIR);

/** A step's journal file: `<stateDir>/steps/<stepName>.json`. */
export const stepFile = (stepName: string, stateDir: string): string =>
  resolve(stateDir, "steps", `${stepName}.json`);

export const readSaved = async (subject: string, file: string): Promise<string | undefined> => {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw new StepError({
      message: `${subject}: could not read ${file}: ${failureMessage(error)}`,
    });
  }
};

/** Writes `json` through a unique partial file and renames it into place. */
export const writeSaved = async (subject: string, file: string, json: string): Promise<void> => {
  const partial = `${file}.${process.pid}.${randomUUID()}.partial`;
  try {
    await mkdir(dirname(file), { recursive: true });
  } catch (error) {
    throw new StepError({
      message: `${subject}: could not create the directory for ${file}: ${failureMessage(error)}`,
    });
  }
  try {
    await writeFile(partial, json, "utf8");
    await rename(partial, file);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw new StepError({
      message: `${subject}: could not write ${file}: ${failureMessage(error)}`,
    });
  }
};

/** Encodes `value` to the schema's JSON in `file` (atomically) and returns it decoded back. */
export const saveAndLoad = async <A>(
  subject: string,
  file: string,
  codec: JsonCodec<A>,
  value: unknown,
): Promise<A> => {
  const json = encodeJson(subject, file, codec, value);
  await writeSaved(subject, file, json);
  return decodeJson(subject, file, codec, json);
};
