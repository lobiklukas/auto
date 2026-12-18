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
import { Effect, FileSystem, Path, Schema } from "effect";
import type { ClaimedRun } from "../domain/Executor.ts";
import { runToCompletion } from "./process.ts";
import { runConfigDir } from "./runDirs.ts";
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
  const loaded = yield* runToCompletion({
    command: "bun",
    args: ["--eval", LOADER, configPath],
    cwd: configDir,
    env: settings.baseEnv,
    timeout: settings.configTimeout,
    onFailure: (reason) => new AutoConfigError({ message: `could not load ${label}: ${reason}` }),
  });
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

const KeptConfig = Schema.fromJsonString(AutoConfig);

/**
 * The run's config: loaded from the workspace once, then kept in the run's
 * config dir for the attempts that resume the run. The config runs on the
 * worker's host and an attempt's workflow can rewrite the workspace, so a
 * resumed attempt never loads it from there again once it was kept.
 */
export const runAutoConfig = Effect.fn("runAutoConfig")(function* (
  { run, automation, resume }: ClaimedRun,
  workdir: string,
) {
  const runId = run.id;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* ExecutorSettings;
  const dir = runConfigDir(path, settings.stateRoot, runId);
  const file = path.join(dir, "auto.config.json");
  const failure = (reason: string) =>
    new AutoConfigError({ message: `the config kept for ${runId}: ${reason}` });

  const kept =
    resume && (yield* fs.exists(file).pipe(Effect.mapError((error) => failure(error.message))));
  if (kept) {
    const contents = yield* fs
      .readFileString(file)
      .pipe(Effect.mapError((error) => failure(error.message)));
    return yield* Schema.decodeUnknownEffect(KeptConfig)(contents).pipe(
      Effect.mapError((issue) => failure(issue.message)),
    );
  }
  const config = yield* loadAutoConfig(workdir, automation.autoDir);
  const encoded = yield* Schema.encodeEffect(KeptConfig)(config).pipe(
    Effect.mapError((issue) => failure(issue.message)),
  );
  // Written aside and renamed, so a crash never leaves a partial config to resume with.
  const partial = `${file}.partial`;
  yield* fs.makeDirectory(dir, { recursive: true }).pipe(
    Effect.andThen(fs.writeFileString(partial, encoded, { mode: 0o600 })),
    Effect.andThen(fs.rename(partial, file)),
    Effect.mapError((error) => failure(error.message)),
  );
  return config;
});
