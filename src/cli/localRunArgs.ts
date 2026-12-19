/**
 * The flags `auto run` and `auto dev` share, and the event, env, secrets and
 * API URL they resolve once before running.
 */
import { Effect, Option } from "effect";
import { Flag } from "effect/cli";
import type { EnvVar } from "../domain/Automation.ts";
import type { ResolvedSecret } from "../domain/Executor.ts";
import { parseJson, readSource, secretFromEnv } from "./input.ts";
import { resolveConnection } from "./profiles.ts";

const event = Flag.String("event").pipe(
  Flag.withDescription("The event (AUTO_EVENT): a JSON file, or - for stdin; default {}"),
  Flag.optional,
);

const env = Flag.KeyValuePair("env").pipe(
  Flag.withDescription("A plain env variable KEY=VALUE (repeatable)"),
  Flag.withDefault({}),
);

const secret = Flag.String("secret").pipe(
  Flag.withDescription(
    "Pass $NAME from this shell as a secret: set for the workflow, masked in its output (repeatable)",
  ),
  Flag.atLeast(0),
);

const stateRoot = Flag.String("state-root").pipe(
  Flag.withDescription("Parent of the run's AUTO_STATE_DIR"),
  Flag.withDefault(".auto-state"),
);

/** The shared flag definitions for `auto run` and `auto dev`. */
export const localRunFlags = { event, env, secret, stateRoot };

export type LocalRunFlagValues = {
  readonly event: Option.Option<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly secret: ReadonlyArray<string>;
};

export type LocalRunInputs = {
  readonly event: unknown;
  readonly env: ReadonlyArray<EnvVar>;
  readonly secrets: ReadonlyArray<ResolvedSecret>;
  readonly apiUrl: string;
};

/** Parses the event once, resolves secrets from this shell's env, and reads the connection. */
export const resolveLocalRunInput = Effect.fn("cli.resolveLocalRunInput")(function* (
  input: LocalRunFlagValues,
) {
  const event = yield* Option.match(input.event, {
    onNone: () => Effect.succeed({}),
    onSome: (source) => readSource(source).pipe(Effect.flatMap((text) => parseJson(text, source))),
  });
  const secrets = yield* Effect.forEach(input.secret, (name) =>
    secretFromEnv(name, "--secret").pipe(
      Effect.map((value): ResolvedSecret => ({ env: name, value })),
    ),
  );
  const apiUrl = yield* resolveConnection.pipe(
    Effect.map((connection) => connection.url),
    Effect.catchTag("NotLoggedIn", () => Effect.succeed("")),
  );
  const env = Object.entries(input.env).map(([key, value]) => ({ key, value }));
  return { event, env, secrets, apiUrl } satisfies LocalRunInputs;
});
