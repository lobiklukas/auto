/**
 * A container's env, secrets included, goes through `docker run --env-file`,
 * never through argv (which `ps` shows to every user on the host). The file
 * is the worker's alone: mode 0600 in a private temp dir that no container
 * mounts, and it exists only while the container starts.
 */
import { Effect, FileSystem, Path, Result, type Scope } from "effect";
import { RuntimeError } from "../runtime/contract.ts";

/** One `KEY=value` line each; docker's env-file format has no quoting, so a line break cannot be carried. */
export const formatEnvFile = (
  env: Readonly<Record<string, string>>,
): Result.Result<string, string> => {
  const broken = Object.entries(env).find(([, value]) => /[\r\n]/.test(value));
  if (broken !== undefined) {
    return Result.fail(
      `env ${broken[0]} contains a line break, which the container runtime cannot pass (docker --env-file)`,
    );
  }
  return Result.succeed(
    Object.entries(env)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(""),
  );
};

/** Writes `contents` to a 0600 file in a new private temp dir; both are removed when the scope closes. Answers its path. */
export const writeEnvFile = (
  contents: string,
): Effect.Effect<string, RuntimeError, FileSystem.FileSystem | Path.Path | Scope.Scope> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-env-" });
    const file = path.join(dir, "env");
    yield* fs.writeFileString(file, contents, { flag: "wx", mode: 0o600 });
    return file;
  }).pipe(
    Effect.mapError(
      (error) => new RuntimeError({ message: `could not write the env file: ${error.message}` }),
    ),
  );
