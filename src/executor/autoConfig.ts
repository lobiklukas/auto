/** Loads and decodes `<autoDir>/auto.config.{ts,js,mjs}` from a workspace. */
import { AutoConfig } from "@auto/sdk";
import { Effect, FileSystem, Path, Schema } from "effect";

export class AutoConfigError extends Schema.TaggedError<AutoConfigError>()("AutoConfigError", {
  message: Schema.String,
}) {}

const CONFIG_FILES = ["auto.config.ts", "auto.config.js", "auto.config.mjs"];

const ConfigModule = Schema.Struct({ default: AutoConfig });

/**
 * `version` makes each load a fresh module (a query on the import URL), so an
 * edited config is picked up by the next run of a long-lived worker.
 */
export const loadAutoConfig = Effect.fn("loadAutoConfig")(function* (
  workdir: string,
  autoDir: string,
  version: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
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
  const url = yield* path
    .toFileUrl(configPath)
    .pipe(Effect.mapError((error) => new AutoConfigError({ message: error.message })));
  url.searchParams.set("v", version);
  const loaded = yield* Effect.tryPromise({
    try: (): Promise<unknown> => import(url.href),
    catch: (error) =>
      new AutoConfigError({
        message: `could not load ${label}: ${error instanceof Error ? error.message : String(error)}`,
      }),
  });
  const decoded = yield* Schema.decodeUnknownEffect(ConfigModule)(loaded).pipe(
    Effect.mapError(
      (issue) => new AutoConfigError({ message: `invalid ${label}: ${issue.message}` }),
    ),
  );
  return decoded.default;
});
