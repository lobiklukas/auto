/**
 * A container's env, secrets included, goes through `docker run --env-file`,
 * never through argv (which `ps` shows to every user on the host). The file
 * is readable by the worker only and exists only while the container starts.
 */
import { Effect, FileSystem, Result, type Scope } from "effect";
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

/** Writes `contents` to `path` with mode 0600; the file is removed when the scope closes. */
export const writeEnvFile = (
  path: string,
  contents: string,
): Effect.Effect<void, RuntimeError, FileSystem.FileSystem | Scope.Scope> =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    Effect.acquireRelease(
      fs.remove(path).pipe(
        Effect.ignore,
        Effect.andThen(fs.writeFileString(path, contents, { flag: "wx", mode: 0o600 })),
        Effect.mapError(
          (error) =>
            new RuntimeError({ message: `could not write the env file: ${error.message}` }),
        ),
      ),
      () => fs.remove(path).pipe(Effect.ignore),
    ),
  );
