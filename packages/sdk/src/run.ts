/**
 * `runContext()`: the run's `AUTO_*` variables and its event as a typed
 * object, for a workflow that wants them decoded. Optional: the env contract
 * works without the SDK.
 */
import { Context, Result, Schema } from "effect";
import { Runtime } from "./runtime.ts";

const NonEmpty = Schema.NonEmptyString;
const PositiveIntFromString = Schema.NumberFromString.pipe(
  Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
);

/** The `AUTO_*` variables the executor sets for every workflow command. */
export const RunEnv = Schema.Struct({
  AUTO_RUN_ID: NonEmpty,
  AUTO_ATTEMPT: PositiveIntFromString,
  AUTO_AUTOMATION_ID: NonEmpty,
  AUTO_AUTOMATION_NAME: Schema.String,
  AUTO_WORKDIR: NonEmpty,
  AUTO_AUTO_DIR: NonEmpty,
  AUTO_RUNTIME: Runtime,
  AUTO_STATE_DIR: NonEmpty,
  AUTO_PORT_BASE: PositiveIntFromString,
  /** Empty when `auto run` has no server configured. */
  AUTO_URL: Schema.String,
  AUTO_EVENT: Schema.String,
});
export type RunEnv = typeof RunEnv.Type;

/** A run as its workflow sees it. */
export type RunContext<Event = unknown> = {
  readonly runId: string;
  /** 1, then +1 each time a lost run is resumed. */
  readonly attempt: number;
  /** True on a resumed attempt: `stateDir` (and a git repo's checkout) hold the earlier attempt's work. */
  readonly resumed: boolean;
  readonly automationId: string;
  readonly automationName: string;
  /** The checked-out repository. */
  readonly workdir: string;
  /** The `.auto` folder, relative to `workdir`. */
  readonly autoDir: string;
  readonly runtime: Runtime;
  /** Kept across the attempts of the run: the place for durable state. */
  readonly stateDir: string;
  /** The first of 100 ports no other run on the worker uses. */
  readonly portBase: number;
  /** The auto server's base URL; "" for a local `auto run` without one. */
  readonly apiUrl: string;
  /** The trigger's event (`AUTO_EVENT`), decoded with the given schema. */
  readonly event: Event;
};

/** The run as a `Context.Service`: `const context = yield* WorkflowContext`. */
export class WorkflowContext extends Context.Service<WorkflowContext, RunContext>()(
  "auto/sdk/WorkflowContext",
) {}

export class RunContextError extends Schema.TaggedError<RunContextError>()("RunContextError", {
  message: Schema.String,
}) {}

type EventSchema = Schema.ConstraintDecoder<unknown>;

/**
 * Decodes the run's `AUTO_*` variables and its event from `env` (the
 * process env by default). Throws a `RunContextError` that names the bad
 * variable when the workflow does not run under auto or the event does not
 * match `event`.
 */
export function runContext(options?: {
  readonly env?: Readonly<Record<string, string | undefined>>;
}): RunContext;
export function runContext<S extends EventSchema>(options: {
  readonly event: S;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): RunContext<S["Type"]>;
export function runContext(
  options: {
    readonly event?: EventSchema;
    readonly env?: Readonly<Record<string, string | undefined>>;
  } = {},
): RunContext {
  const decode = <S extends EventSchema>(what: string, schema: S, input: unknown): S["Type"] => {
    const result = Schema.decodeUnknownResult(schema, { errors: "all" })(input);
    if (Result.isFailure(result)) {
      throw new RunContextError({ message: `invalid ${what}: ${result.failure.message}` });
    }
    return result.success;
  };
  const env = decode("run env", RunEnv, options.env ?? process.env);
  const event = decode(
    "AUTO_EVENT",
    Schema.fromJsonString(options.event ?? Schema.Unknown),
    env.AUTO_EVENT,
  );
  return {
    runId: env.AUTO_RUN_ID,
    attempt: env.AUTO_ATTEMPT,
    resumed: env.AUTO_ATTEMPT > 1,
    automationId: env.AUTO_AUTOMATION_ID,
    automationName: env.AUTO_AUTOMATION_NAME,
    workdir: env.AUTO_WORKDIR,
    autoDir: env.AUTO_AUTO_DIR,
    runtime: env.AUTO_RUNTIME,
    stateDir: env.AUTO_STATE_DIR,
    portBase: env.AUTO_PORT_BASE,
    apiUrl: env.AUTO_URL,
    event,
  };
}
