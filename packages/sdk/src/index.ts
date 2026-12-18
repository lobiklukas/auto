import * as Schema from "effect/Schema";

/**
 * Where a workflow runs. The author always declares this: the platform never
 * guesses a tier from the repository's contents.
 */
export const Runtime = Schema.Literals(["isolate", "container", "sandbox"]);
export type Runtime = typeof Runtime.Type;

/**
 * The typed contract of `.auto/auto.config.ts`.
 *
 * - `runtime`   the tier the author requires (required, never inferred)
 * - `setup`     a command run before every workflow run (optional)
 * - `run`       the command that executes the workflow
 * - `timeout`   a duration string such as "30s" or "5m" (default "60s")
 */
export const AutoConfig = Schema.Struct({
  runtime: Runtime,
  setup: Schema.optional(Schema.String),
  run: Schema.String,
  timeout: Schema.optional(Schema.String),
});
export type AutoConfig = typeof AutoConfig.Type;

/** Identity helper: gives `.auto/auto.config.ts` full type checking. */
export const defineConfig = (config: AutoConfig): AutoConfig => config;
