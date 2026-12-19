/**
 * The `auto` command tree and how a failure becomes output and an exit code.
 * `main.ts` runs it on Bun; the tests run it on in-memory stdio.
 */
import { Effect, Stdio } from "effect";
import { CliError, CliOutput, Command } from "effect/cli";
import { automations } from "./commands/automations.ts";
import { deliveries } from "./commands/deliveries.ts";
import { dev } from "./commands/dev.ts";
import { init } from "./commands/init.ts";
import { login } from "./commands/login.ts";
import { mcp } from "./commands/mcp.ts";
import { notifications } from "./commands/notifications.ts";
import { run } from "./commands/run.ts";
import { runs } from "./commands/runs.ts";
import { secrets } from "./commands/secrets.ts";
import { trigger } from "./commands/trigger.ts";
import { validate } from "./commands/validate.ts";
import { ExitCode, type Failure, failureOf } from "./failures.ts";
import { JsonFlag, jsonOutput, writeStderr } from "./output.ts";
import { ProfileFlag } from "./profiles.ts";
import { CLI_VERSION } from "./version.ts";

const autoCommand = Command.make("auto").pipe(
  Command.withDescription(
    "Set up, run and debug auto workflows. Prints JSON when stdout is not a terminal (or with --json). " +
      "Exit codes: 0 ok, 1 failed, 2 usage, 3 not found, 4 unauthorized, 5 run cancelled, 6 unreachable.",
  ),
  Command.withSubcommands([
    login,
    init,
    validate,
    run,
    dev,
    automations,
    secrets,
    trigger,
    deliveries,
    notifications,
    runs,
    mcp,
  ]),
  Command.withGlobalFlags([JsonFlag, ProfileFlag]),
);

/** The failure as `{ error, code }` JSON or an `error:` line; stderr is the last place to report to. */
const writeFailure = (failure: Pick<Failure, "code" | "error">, json: boolean) =>
  writeStderr(
    `${json ? JSON.stringify({ error: failure.error, code: failure.code }) : `error: ${failure.error}`}\n`,
  ).pipe(Effect.ignore);

/**
 * The usage error in `event`, if it is one: an invalid invocation, or a group
 * run without a subcommand (help the user did not ask for).
 */
const usageError = (event: CliOutput.Presenter.Event): string | undefined => {
  switch (event._tag) {
    case "InvalidInvocation":
      return event.errors.map((error) => error.message).join("; ");
    case "Help":
      return event.reason === "Implicit"
        ? `${event.commandPath.join(" ")} needs a subcommand (see --help)`
        : undefined;
    case "Version":
      return undefined;
  }
};

/**
 * Help and the version as the CLI module prints them. A usage error with JSON
 * output is `{ error, code: "UsageError" }` on stderr and nothing on stdout,
 * so a caller that parses stdout never reads the help text.
 */
const presenter = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const json = yield* jsonOutput;
  return CliOutput.Presenter.of({
    present: (event) => {
      const error = json ? usageError(event) : undefined;
      return error === undefined
        ? CliOutput.defaultPresenter.present(event)
        : writeFailure({ code: "UsageError", error }, true).pipe(
            Effect.provideService(Stdio.Stdio, stdio),
          );
    },
  });
});

/**
 * Runs the command line from `Stdio` and returns its exit code. Help is
 * printed by the CLI module and usage errors by `presenter`; every other
 * failure, a defect included, is printed here. A CLI error reaching here is
 * a usage error: help that was asked for succeeds.
 */
export const runCli = Effect.gen(function* () {
  const present = yield* presenter;
  return yield* Command.run(autoCommand, { version: CLI_VERSION }).pipe(
    Effect.as<ExitCode>(ExitCode.ok),
    Effect.provideService(CliOutput.Presenter, present),
  );
}).pipe(
  Effect.catch((error) =>
    CliError.isCliError(error)
      ? Effect.succeed(ExitCode.usage)
      : Effect.gen(function* () {
          const failure = failureOf(error);
          yield* writeFailure(failure, yield* jsonOutput);
          return failure.exitCode;
        }),
  ),
  Effect.catchDefect((defect) =>
    Effect.gen(function* () {
      const error = defect instanceof Error ? defect.message : String(defect);
      yield* writeFailure({ code: "Defect", error }, yield* jsonOutput);
      return ExitCode.failed;
    }),
  ),
);
