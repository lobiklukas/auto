import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";

/**
 * Where a workflow runs. The author always declares this: the platform never
 * guesses a tier from the repository's contents. `process` is a host process.
 */
export const Runtime = Schema.Literals(["process", "container", "sandbox"]);
export type Runtime = typeof Runtime.Type;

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
 * The typed contract of `.auto/auto.config.ts`.
 *
 * - `runtime`    the tier the author requires (required, never inferred)
 * - `setup`      a command run before every workflow run (optional)
 * - `run`        the command that executes the workflow
 * - `timeout`    a duration string such as "30s", "5m" or "3h" (default 60s, max 12h);
 *                decoded to a `Duration`
 * - `image` / `dockerfile`  container: exactly one of them
 * - `resources`  container: cpu and memory limits
 * - `docker`     container: mount the Docker socket (compose, testcontainers)
 * - `cache`      container: named cache volumes, e.g. `["yarn:/home/node/.yarn/berry/cache"]`
 */
export const AutoConfig = Schema.Struct({
  runtime: Runtime,
  setup: Schema.optional(Schema.String),
  run: Schema.String,
  timeout: Timeout.pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_TIMEOUT))),
  image: Schema.optional(Schema.String),
  dockerfile: Schema.optional(Schema.String),
  resources: Schema.optional(ContainerResources),
  docker: Schema.optional(Schema.Boolean),
  cache: Schema.optional(Schema.Array(Schema.String)),
}).pipe(
  Schema.check(
    Schema.makeFilter((config: { runtime: Runtime; image?: unknown; dockerfile?: unknown }) =>
      config.runtime === "container" &&
      (config.image === undefined) === (config.dockerfile === undefined)
        ? 'runtime "container" needs exactly one of image or dockerfile'
        : undefined,
    ),
  ),
);
/** A decoded config: `timeout` is a `Duration`, the default applied. */
export type AutoConfig = typeof AutoConfig.Type;
/** A config as its author writes it. */
export type AutoConfigInput = typeof AutoConfig.Encoded;

/** Identity helper: gives `.auto/auto.config.ts` full type checking. */
export const defineConfig = (config: AutoConfigInput): AutoConfigInput => config;
