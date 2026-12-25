/**
 * How commands print. With `--json`, or whenever stdout is not a terminal, a
 * command prints one JSON document on stdout (log streams print one JSON
 * object per line) and a failure prints `{ error, code }` on stderr; otherwise
 * a human table or summary, and an `error:` line. Progress goes to stderr
 * either way.
 */
import { Effect, Option, Stdio, Stream } from "effect";
import { Flag, GlobalFlag } from "effect/cli";
import type { HookResponse } from "../domain/Delivery.ts";
import type { LogStream } from "../domain/Run.ts";
import type { LocalRun } from "./localRun.ts";
import { traceText } from "./traceText.ts";

/** Parsed so that help lists it and the parser accepts it; `jsonOutput` decides. */
export const JsonFlag = GlobalFlag.Setting("json")({
  flag: Flag.Boolean("json").pipe(
    Flag.withDescription("Print JSON (the default when stdout is not a terminal)"),
    Flag.withDefault(false),
  ),
});

/** The values the CLI parser takes for a boolean flag. */
const TRUE_VALUES: ReadonlyArray<string> = ["true", "yes", "on", "1", "y"];
const FALSE_VALUES: ReadonlyArray<string> = ["false", "no", "off", "0", "n"];

const booleanValue = (text: string | undefined): Option.Option<boolean> => {
  if (text === undefined) return Option.none();
  if (TRUE_VALUES.includes(text)) return Option.some(true);
  if (FALSE_VALUES.includes(text)) return Option.some(false);
  return Option.none();
};

/**
 * The value `args` give `--json`, read as the parser reads a boolean flag:
 * `--json`, `--json <bool>`, `--json=<bool>` or `--no-json`, the last one
 * before any `--` winning.
 */
export const jsonFlagValue = (args: ReadonlyArray<string>): Option.Option<boolean> => {
  let value = Option.none<boolean>();
  for (const [index, arg] of args.entries()) {
    if (arg === "--") break;
    if (arg === "--no-json") value = Option.some(false);
    if (arg === "--json") value = Option.orElseSome(booleanValue(args[index + 1]), () => true);
    if (arg.startsWith("--json=")) {
      value = Option.orElse(booleanValue(arg.slice("--json=".length)), () => value);
    }
  }
  return value;
};

/**
 * Whether this invocation prints JSON: as `--json` says, else when stdout is
 * not a terminal. It reads the raw arguments, so a usage error (when nothing
 * was parsed) and a failure (after the parsed flags are gone) decide it the
 * same way a command does.
 */
export const jsonOutput = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const flagged = jsonFlagValue(yield* stdio.args);
  if (Option.isSome(flagged)) return flagged.value;
  return !(yield* stdio.stdoutIsTerminal);
});

const write = (target: "stdout" | "stderr", text: string) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    yield* Stream.make(text).pipe(Stream.run(stdio[target]()));
  });

export const writeStdout = (text: string) => write("stdout", text);
export const writeStderr = (text: string) => write("stderr", text);

/** Prints `value` as JSON, or `human(value)` for a terminal. */
export const emit = <A>(value: A, human: (value: A) => string) =>
  Effect.gen(function* () {
    const text = (yield* jsonOutput) ? JSON.stringify(value, null, 2) : human(value);
    yield* writeStdout(`${text}\n`);
  });

/** Columns padded to their widest cell; the last column is not padded. */
export const table = (
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): string => {
  if (rows.length === 0) return "(none)";
  const all = [headers, ...rows];
  const widths = headers.map((_, column) =>
    Math.max(...all.map((row) => (row[column] ?? "").length)),
  );
  return all
    .map((row) =>
      row
        .map((cell, column) =>
          column === row.length - 1 ? cell : cell.padEnd(widths[column] ?? 0),
        )
        .join("  "),
    )
    .join("\n");
};

/** `key: value` lines for one record. */
export const fields = (entries: ReadonlyArray<readonly [string, string]>): string => {
  const width = Math.max(...entries.map(([key]) => key.length));
  return entries.map(([key, value]) => `${`${key}:`.padEnd(width + 1)} ${value}`).join("\n");
};

export const orDash = (value: string | number | null | undefined): string =>
  value === null || value === undefined ? "-" : String(value);

/** What `auto run` and `auto dev` print for a local run: its result, after its trace when it has one. */
export const localRunText = ({ result: outcome, spans }: LocalRun): string => {
  const result = fields([
    ["run", outcome.runId],
    ["status", outcome.status],
    ["exit code", orDash(outcome.exitCode)],
    ["error", orDash(outcome.error)],
    ...(outcome.result === null
      ? []
      : [["result", JSON.stringify(outcome.result) ?? "null"] as const]),
    ["state", outcome.stateDir],
  ]);
  return spans.length === 0 ? result : `${traceText(spans)}\n\n${result}`;
};

/** A hook's or a manual run's answer: the delivery and the run it queued. */
export const hookResponseText = (response: HookResponse): string =>
  fields([
    ["delivery", response.delivery.id],
    ["status", response.delivery.status],
    ["reason", orDash(response.delivery.reason)],
    ["run", response.run === null ? "-" : `${response.run.id} (${response.run.status})`],
  ]);

type LogText = { readonly stream: LogStream; readonly text: string };

/** The executor's own lines are marked, so they read apart from the workflow's output. */
const logText = (chunk: LogText): string =>
  chunk.stream === "system" ? chunk.text.replace(/^(?=.)/gm, "auto: ") : chunk.text;

/** Workflow output as a terminal shows it: stdout on stdout, the rest on stderr. */
export const writeLog = (chunk: LogText) =>
  chunk.stream === "stdout" ? writeStdout(chunk.text) : writeStderr(logText(chunk));

/** Workflow output when stdout is kept for a JSON result: all of it on stderr. */
export const writeLogToStderr = (chunk: LogText) => writeStderr(logText(chunk));
