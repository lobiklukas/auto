/**
 * Loads and decodes `<autoDir>/auto.config.{ts,js,mjs}` from a workspace.
 *
 * The config is imported by a short-lived `bun` process that prints its
 * default export as JSON; the worker never imports a repository's code. So
 * every load sees the file as it is now, nothing stays loaded in the
 * long-lived worker, and the config's top-level code never runs where the
 * secrets of the worker's runs are.
 */
import { AutoConfig } from "@auto/sdk";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { ExecutorSettings } from "./settings.ts";

export class AutoConfigError extends Schema.TaggedError<AutoConfigError>()("AutoConfigError", {
  message: Schema.String,
}) {}

const CONFIG_FILES = ["auto.config.ts", "auto.config.js", "auto.config.mjs"];

/** Run by `bun --eval` with the config's path as its argument. */
const LOADER =
  "const module = await import(process.argv[1]); process.stdout.write(JSON.stringify({ default: module.default ?? null }));";

const LoadedConfig = Schema.fromJsonString(Schema.Struct({ default: AutoConfig }));

/** Bun reports a thrown error as an `error: <message>` line after a source excerpt. */
const failureReason = (stderr: string, exitCode: number): string =>
  stderr
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("error:")) ??
  (stderr.trim() === "" ? `the loader exited with code ${exitCode}` : stderr.trim());

export const loadAutoConfig = Effect.fn("loadAutoConfig")(function* (
  workdir: string,
  autoDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* ExecutorSettings;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const configDir = path.join(workdir, autoDir);
  const candidates = CONFIG_FILES.map((name) => path.join(configDir, name));
  const exists = yield* Effect.forEach(candidates, (candidate) =>
    fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)),
  );
  const configPath = candidates[exists.indexOf(true)];
  if (configPath === undefined) {
    return yield* new AutoConfigError({
      message: `no ${CONFIG_FILES.join("/")} in ${autoDir} (${configDir})`,
    });
  }
  const label = `${autoDir}/${path.basename(configPath)}`;
  const loaded = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("bun", ["--eval", LOADER, configPath], {
          cwd: configDir,
          env: settings.baseEnv,
          extendEnv: false,
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr, exitCode: Number(exitCode) };
    }),
  ).pipe(
    Effect.mapError(
      (error) => new AutoConfigError({ message: `could not load ${label}: ${error.message}` }),
    ),
  );
  if (loaded.exitCode !== 0) {
    return yield* new AutoConfigError({
      message: `could not load ${label}: ${failureReason(loaded.stderr, loaded.exitCode)}`,
    });
  }
  const decoded = yield* Schema.decodeUnknownEffect(LoadedConfig)(loaded.stdout).pipe(
    Effect.mapError(
      (issue) => new AutoConfigError({ message: `invalid ${label}: ${issue.message}` }),
    ),
  );
  return decoded.default;
});
