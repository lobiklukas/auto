/** Reading what a command is given: a file or stdin (`-`), a JSON body, a secret value. */
import { Config, Effect, FileSystem, Option, Redacted, Schema, Stdio, Stream } from "effect";
import { Prompt } from "effect/cli";
import { InvalidInput } from "./failures.ts";

const readStdin = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  return yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString);
});

/** The text of `source`: a file path, or `-` for stdin. */
export const readSource = Effect.fn("cli.readSource")(function* (source: string) {
  if (source === "-") return yield* readStdin;
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .readFileString(source)
    .pipe(
      Effect.mapError(
        (error) => new InvalidInput({ message: `could not read ${source}: ${error.message}` }),
      ),
    );
});

/** The name of `source` in a message. */
export const sourceName = (source: string): string => (source === "-" ? "stdin" : source);

/** `text` parsed as JSON, or an `InvalidInput` naming its source. */
export const parseJson = (text: string, source: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
    Effect.mapError(
      (error) =>
        new InvalidInput({ message: `${sourceName(source)} is not JSON: ${error.message}` }),
    ),
  );

/**
 * A secret value from stdin without its final newline (so `echo value |`
 * works), or a hidden prompt when stdin is a terminal. It is never printed.
 */
export const readSecretValue = Effect.fn("cli.readSecretValue")(function* (name: string) {
  const stdio = yield* Stdio.Stdio;
  const value = (yield* stdio.stdinIsTerminal)
    ? yield* Prompt.run(Prompt.Hidden({ message: `Value of ${name}` }))
    : Redacted.make((yield* readStdin).replace(/\r?\n$/, ""));
  if (Redacted.value(value) === "") {
    return yield* new InvalidInput({ message: `no value for ${name} on stdin` });
  }
  return value;
});

/** An env variable of this shell that is set and not blank. */
export const envVariable = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map(Option.filter((value) => value.trim() !== "")),
  );

/** A secret env variable of this shell that is set and not blank, kept `Redacted`. */
export const secretEnvVariable = (name: string) =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map(Option.filter((value) => Redacted.value(value).trim() !== "")),
  );

/** The value of the env variable `name` in this shell, which `flag` named. */
export const secretFromEnv = Effect.fn("cli.secretFromEnv")(function* (name: string, flag: string) {
  const value = yield* secretEnvVariable(name);
  if (Option.isNone(value)) {
    return yield* new InvalidInput({ message: `${flag} ${name}: $${name} is not set` });
  }
  return value.value;
});
