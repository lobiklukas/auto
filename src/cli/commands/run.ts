/**
 * `auto run`: runs a workflow once on this machine with the executor's
 * modules and env contract. No server is needed.
 */
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import type { ResolvedSecret } from "../../domain/Executor.ts";
import { runNotSucceeded } from "../failures.ts";
import { parseJson, readSource, secretFromEnv } from "../input.ts";
import { localSettings, runLocally } from "../localRun.ts";
import { emit, fields, jsonOutput, orDash, writeLog, writeLogToStderr } from "../output.ts";
import { resolveConnection } from "../profiles.ts";
import { autoDirFlag, repoDirArgument } from "../workflowDir.ts";

export const run = Command.make(
  "run",
  {
    dir: repoDirArgument,
    autoDir: autoDirFlag,
    event: Flag.String("event").pipe(
      Flag.withDescription("The event (AUTO_EVENT): a JSON file, or - for stdin; default {}"),
      Flag.optional,
    ),
    env: Flag.KeyValuePair("env").pipe(
      Flag.withDescription("A plain env variable KEY=VALUE (repeatable)"),
      Flag.withDefault({}),
    ),
    secret: Flag.String("secret").pipe(
      Flag.withDescription(
        "Pass $NAME from this shell as a secret: set for the workflow, masked in its output (repeatable)",
      ),
      Flag.atLeast(0),
    ),
    stateRoot: Flag.String("state-root").pipe(
      Flag.withDescription("Parent of the run's AUTO_STATE_DIR"),
      Flag.withDefault(".auto-state"),
    ),
  },
  Effect.fn("cli.run")(function* (input) {
    const event = yield* Option.match(input.event, {
      onNone: () => Effect.succeed({}),
      onSome: (source) =>
        readSource(source).pipe(Effect.flatMap((text) => parseJson(text, source))),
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
    const json = yield* jsonOutput;
    const result = yield* runLocally({
      repo: input.dir,
      autoDir: input.autoDir,
      event,
      env: Object.entries(input.env).map(([key, value]) => ({ key, value })),
      secrets,
      // JSON keeps stdout for the result, so the workflow's output goes to stderr. Output
      // that cannot be written is dropped: retrying it would not help, and the run goes on.
      onLogs: (chunks) =>
        Effect.forEach(chunks, (chunk) => (json ? writeLogToStderr(chunk) : writeLog(chunk)), {
          discard: true,
        }).pipe(Effect.ignore),
    }).pipe(Effect.provide(localSettings({ apiUrl, stateRoot: input.stateRoot })));
    yield* emit(result, (outcome) =>
      fields([
        ["run", outcome.runId],
        ["status", outcome.status],
        ["exit code", orDash(outcome.exitCode)],
        ["error", orDash(outcome.error)],
        ...(outcome.result === null
          ? []
          : [["result", JSON.stringify(outcome.result) ?? "null"] as const]),
        ["state", outcome.stateDir],
      ]),
    );
    if (result.status !== "succeeded") {
      return yield* runNotSucceeded({ id: result.runId, ...result });
    }
  }),
).pipe(
  Command.withDescription(
    "Run the workflow at <dir>/<auto-dir> once, locally, as the executor would; exits 0 when it succeeds",
  ),
  Command.withExamples([
    {
      command: "auto run . --event .auto/event.json --env GREETING=hola",
      description: "Run ./.auto with a sample event",
    },
    {
      command: 'echo \'{"name":"auto"}\' | auto run examples/hello-auto --event -',
      description: "The event from stdin",
    },
  ]),
);
