import { Duration, Effect, Schema, SchemaIssue, SchemaTransformation } from "effect";
import { Runtime } from "./runtime.ts";

export { Runtime } from "./runtime.ts";
export { RunContextError, RunEnv, runContext, WorkflowContext, type RunContext } from "./run.ts";
export { StepError, StepName, step, stepEffect, type StepOptions } from "./steps.ts";
export { runWorkflow, type WorkflowOptions } from "./effect.ts";

export const DEFAULT_TIMEOUT = "60s";
export const MAX_TIMEOUT_MS = 12 * 60 * 60 * 1000;

const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const;
const TIMEOUT_PATTERN = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/;

/**
 * Parses a duration such as "30s", "5m" or "3h" into milliseconds; anything
 * malformed, non-positive or over 12 h is `undefined`.
 */
export const parseTimeoutMs = (timeout: string): number | undefined => {
  const match = TIMEOUT_PATTERN.exec(timeout.trim());
  if (match === null) return undefined;
  const [, amount, unit] = match;
  if (amount === undefined || (unit !== "ms" && unit !== "s" && unit !== "m" && unit !== "h")) {
    return undefined;
  }
  const ms = Math.ceil(Number(amount) * UNIT_MS[unit]);
  return ms > 0 && ms <= MAX_TIMEOUT_MS ? ms : undefined;
};

/** A duration string such as "30s", "5m" or "3h" (max 12h), decoded to a `Duration`. */
export const Timeout = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Duration,
    SchemaTransformation.transformEffect({
      decode: (timeout: string) => {
        const ms = parseTimeoutMs(timeout);
        return ms === undefined
          ? Effect.fail(
              new SchemaIssue.InvalidValue({
                message: `invalid timeout "${timeout}": use a positive duration such as "30s", "5m" or "3h" (max 12h)`,
              }),
            )
          : Effect.succeed(Duration.millis(ms));
      },
      encode: (duration: Duration.Duration) => Effect.succeed(`${Duration.toMillis(duration)}ms`),
    }),
  ),
);

/** Container limits, e.g. `{ cpus: 2, memory: "12g" }`. */
export const ContainerResources = Schema.Struct({
  cpus: Schema.optional(Schema.Number.pipe(Schema.check(Schema.isGreaterThan(0)))),
  memory: Schema.optional(Schema.String.pipe(Schema.check(Schema.isPattern(/^\d+[kmg]?$/i)))),
});
export type ContainerResources = typeof ContainerResources.Type;

/**
 * A named cache volume, `"name:/absolute/path"`: the name a letter or digit
 * then letters, digits, `_`, `.` or `-`; the path without `:` or `,` (docker's
 * mount syntax).
 */
export const CacheEntry = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.-]*:\/[^:,]*$/, {
      message: 'a cache entry is "name:/absolute/path"',
    }),
  ),
);

/** What every runtime takes. */
const commonFields = {
  setup: Schema.optional(Schema.String),
  run: Schema.String,
  timeout: Timeout.pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_TIMEOUT))),
};

const containerFields = {
  resources: Schema.optional(ContainerResources),
  docker: Schema.optional(Schema.Boolean),
  cache: Schema.optional(Schema.Array(CacheEntry)),
};

/** A field another runtime takes, refused here. */
const refused = (message: string) => Schema.optionalKey(Schema.Never.annotate({ message }));

const ONE_IMAGE_SOURCE = 'runtime "container" takes exactly one of image or dockerfile';
const imageSource = Schema.String.pipe(Schema.annotateKey({ messageMissingKey: ONE_IMAGE_SOURCE }));

const noDockerFields = {
  dockerfile: refused('dockerfile is for runtime "container"'),
  docker: refused('docker is for runtime "container"'),
  cache: refused('cache is for runtime "container"'),
};

const ProcessConfig = Schema.Struct({
  runtime: Schema.Literal("process"),
  ...commonFields,
  ...noDockerFields,
  image: refused('image is for runtime "container" or "sandbox"'),
  resources: refused('resources is for runtime "container" or "sandbox"'),
});

const SandboxConfigSchema = Schema.Struct({
  runtime: Schema.Literal("sandbox"),
  ...commonFields,
  ...noDockerFields,
  image: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.annotateKey({ messageMissingKey: 'runtime "sandbox" needs an image' }),
  ),
  resources: Schema.optional(ContainerResources),
});

const ImageContainerConfig = Schema.Struct({
  runtime: Schema.Literal("container"),
  ...commonFields,
  ...containerFields,
  image: imageSource,
  dockerfile: refused(ONE_IMAGE_SOURCE),
});

const DockerfileContainerConfig = Schema.Struct({
  runtime: Schema.Literal("container"),
  ...commonFields,
  ...containerFields,
  dockerfile: imageSource,
  image: refused(ONE_IMAGE_SOURCE),
});

/**
 * The typed contract of `.auto/auto.config.ts`, one shape per runtime.
 *
 * - `runtime`    the tier the author requires (required, never inferred)
 * - `setup`      a command run before every workflow run (optional)
 * - `run`        the command that executes the workflow
 * - `timeout`    a duration string such as "30s", "5m" or "3h" (default 60s, max 12h);
 *                decoded to a `Duration`
 * - `image` / `dockerfile`  container: exactly one of them; sandbox: `image` only
 * - `resources`  container and sandbox: cpu and memory limits
 * - `docker`     container: mount the Docker socket (compose, testcontainers)
 * - `cache`      container: named cache volumes, e.g. `["yarn:/home/node/.yarn/berry/cache"]`
 */
export const AutoConfig = Schema.Union([
  ProcessConfig,
  ImageContainerConfig,
  DockerfileContainerConfig,
  SandboxConfigSchema,
]).annotate({
  message: `expected a config whose runtime is one of ${Runtime.literals.map((runtime) => `"${runtime}"`).join(", ")}`,
});
/** A decoded config: `timeout` is a `Duration`, the default applied. */
export type AutoConfig = typeof AutoConfig.Type;
/** A decoded `runtime: "container"` config: an image or a dockerfile. */
export type ContainerConfig = Extract<AutoConfig, { readonly runtime: "container" }>;
/** A decoded `runtime: "sandbox"` config: one GKE Sandbox pod per attempt. */
export type SandboxConfig = Extract<AutoConfig, { readonly runtime: "sandbox" }>;
/** A config as its author writes it. */
export type AutoConfigInput = typeof AutoConfig.Encoded;

/** Identity helper: gives `.auto/auto.config.ts` full type checking. */
export const defineConfig = (config: AutoConfigInput): AutoConfigInput => config;
