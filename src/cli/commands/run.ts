/**
 * `auto run`: runs a workflow once on this machine with the executor's
 * modules and env contract. No server is needed.
 */
import { Effect } from "effect";
import { Command } from "effect/cli";
import { localRunFlags, resolveLocalRunInput } from "../localRunArgs.ts";
import { runNotSucceeded } from "../failures.ts";
import { localSettings, runLocally } from "../localRun.ts";
import { emit, jsonOutput, localRunText, writeLog, writeLogToStderr } from "../output.ts";
import { autoDirFlag, repoDirArgument } from "../workflowDir.ts";

export const run = Command.make(
  "run",
  { dir: repoDirArgument, autoDir: autoDirFlag, ...localRunFlags },
  Effect.fn("cli.run")(function* (input) {
    const { event, env, secrets, apiUrl } = yield* resolveLocalRunInput(input);
    const json = yield* jsonOutput;
    const ran = yield* runLocally({
      repo: input.dir,
      autoDir: input.autoDir,
      event,
      env,
      secrets,
      // JSON keeps stdout for the result, so the workflow's output goes to stderr. Output
      // that cannot be written is dropped: retrying it would not help, and the run goes on.
      onLogs: (chunks) =>
        Effect.forEach(chunks, (chunk) => (json ? writeLogToStderr(chunk) : writeLog(chunk)), {
          discard: true,
        }).pipe(Effect.ignore),
    }).pipe(Effect.provide(localSettings({ apiUrl, stateRoot: input.stateRoot })));
    const { result } = ran;
    yield* emit(result, () => localRunText(ran));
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
