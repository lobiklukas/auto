import * as Schema from "effect/Schema";

/**
 * Where a workflow runs. The author always declares this: the platform never
 * guesses a tier from the repository's contents. `process` is a host process.
 */
export const Runtime = Schema.Literals(["process", "container", "sandbox"]);
export type Runtime = typeof Runtime.Type;
