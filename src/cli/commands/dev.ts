/**
 * `auto dev`: run the workflow locally once, then watch the repository and
 * re-run on every change, interrupting a run still in flight. No server is
 * needed; Ctrl-C stops it.
 */
import { Effect, Path } from "effect";
import { Command } from "effect/cli";
import { devLoop, repositoryChanges } from "../dev.ts";
import { localRunFlags, resolveLocalRunInput } from "../localRunArgs.ts";
import { localSettings, runLocally } from "../localRun.ts";
import {
  emit,
  jsonOutput,
  localRunText,
  writeLogToStderr,
  writeStderr,
  writeStdout,
} from "../output.ts";
import { autoDirFlag, repoDirArgument } from "../workflowDir.ts";

export const dev = Command.make(
  "dev",
  { dir: repoDirArgument, autoDir: autoDirFlag, ...localRunFlags },
  Effect.fn("cli.dev")(function* (input) {
    const path = yield* Path.Path;
    const { event, env, secrets, apiUrl } = yield* resolveLocalRunInput(input);
    const json = yield* jsonOutput;
    const repoRoot = path.resolve(input.dir);
    const stateRoot = path.resolve(input.stateRoot);
    const changes = yield* repositoryChanges({ repoRoot, stateRoot });
    yield* devLoop({
      changes,
      runOnce: () =>
        runLocally({
          repo: input.dir,
          autoDir: input.autoDir,
          event,
          env,
          secrets,
          // stdout is kept for the per-run summaries, so all workflow output goes to stderr.
          onLogs: (chunks) =>
            Effect.forEach(chunks, writeLogToStderr, { discard: true }).pipe(Effect.ignore),
        }).pipe(Effect.provide(localSettings({ apiUrl, stateRoot }))),
      // Output that cannot be written is dropped, as in `auto run`'s log callback.
      onResult: (result) =>
        (json ? writeStdout(`${JSON.stringify(result)}\n`) : emit(result, localRunText)).pipe(
          Effect.ignore,
        ),
      onDefect: (message) =>
        writeStderr(`auto: run failed unexpectedly: ${message}\n`).pipe(Effect.ignore),
      onChange: (interrupted) =>
        writeStderr(
          interrupted
            ? "auto: change detected, restarting\n"
            : "auto: change detected, re-running\n",
        ).pipe(Effect.ignore),
    });
  }),
).pipe(
  Command.withDescription(
    "Run the workflow at <dir>/<auto-dir> locally and re-run on changes; Ctrl-C to stop",
  ),
  Command.withExamples([
    {
      command: "auto dev . --event .auto/event.json --env GREETING=hola",
      description: "Iterate on ./.auto; each run's JSON result is one line on stdout",
    },
    {
      command: 'echo \'{"name":"auto"}\' | auto dev examples/hello-auto --event -',
      description: "The event from stdin",
    },
  ]),
);
