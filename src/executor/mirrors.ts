/**
 * One bare mirror per git repository URL under the mirrors root, and a clone
 * of it per run that shares its objects (`git clone --shared`) but has refs,
 * a config and hooks of its own. A run container gets the mirror read-only,
 * so nothing it does reaches the git the worker runs in the mirror. A mirror
 * is fetched under a lock: an in-process mutex, plus a lock file for the
 * other workers sharing the disk. The repository URL and any token are passed
 * to each fetch and never stored in the mirror's config.
 */
import { Context, Duration, Effect, FileSystem, Layer, Path, Redacted, Schema } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { createHash, randomUUID } from "node:crypto";
import { withFileLock } from "./fileLock.ts";
import { makeKeyedMutex } from "./keyedMutex.ts";
import { runToCompletion } from "./process.ts";
import { ExecutorSettings } from "./settings.ts";

export class MirrorError extends Schema.TaggedError<MirrorError>()("MirrorError", {
  message: Schema.String,
}) {}

/** The ref a mirror keeps for the remote's default branch (its `HEAD`). */
export const DEFAULT_BRANCH_REF = "refs/auto/default";

const FETCH_REFSPECS = [
  `+HEAD:${DEFAULT_BRANCH_REF}`,
  "+refs/heads/*:refs/heads/*",
  "+refs/tags/*:refs/tags/*",
];

/** How long a lock file may go without its holder refreshing it before it is taken over. */
const LOCK_STALE_AFTER = Duration.minutes(2);

export type MirrorsShape = {
  /** The mirror directory of a repository URL. */
  readonly mirrorDirOf: (repo: string) => string;
  /**
   * Fetches `repo` into its mirror, then makes `dir` a clone of the mirror
   * detached at `ref` (the default branch when null), whose `origin` is
   * `repo` and whose `origin/<branch>` refs are the mirror's branches. A
   * `token` authenticates an http(s) fetch for that one command.
   */
  readonly checkout: (input: {
    readonly repo: string;
    readonly ref: string | null;
    readonly dir: string;
    /** Where the clone is made before it is renamed to `dir`, so `dir` exists only once complete. */
    readonly partialDir: string;
    readonly token: Redacted.Redacted<string> | undefined;
  }) => Effect.Effect<void, MirrorError>;
};

export class Mirrors extends Context.Service<Mirrors, MirrorsShape>()("auto/executor/Mirrors") {}

/**
 * The env that makes git send `Authorization` on http(s) requests of one
 * command. Env, not `-c`, so the token is not in the argv `ps` shows.
 */
export const tokenGitEnv = (
  repo: string,
  token: Redacted.Redacted<string> | undefined,
): Record<string, string> =>
  token === undefined || !/^https?:\/\//i.test(repo)
    ? {}
    : {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.extraheader",
        GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${Redacted.value(token)}`).toString("base64")}`,
      };

/** `<last path segment>-<hash of the URL>.git`: readable, and one directory per URL. */
const mirrorName = (repo: string): string => {
  const hash = createHash("sha256").update(repo).digest("hex").slice(0, 16);
  const last = repo.replace(/\/+$/, "").split(/[/:]/).at(-1) ?? "";
  const readable = last
    .replace(/\.git$/, "")
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(0, 40);
  return `${readable === "" ? "repo" : readable}-${hash}.git`;
};

export const MirrorsLive: Layer.Layer<
  Mirrors,
  never,
  ExecutorSettings | FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> = Layer.effect(
  Mirrors,
  Effect.gen(function* () {
    const settings = yield* ExecutorSettings;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const mutex = yield* makeKeyedMutex;
    const holder = { workerId: settings.workerId, process: yield* Effect.sync(randomUUID) };
    // A holder runs at most a fetch and a clone, each within the git timeout.
    const waitAtMost = Duration.sum(Duration.times(settings.gitTimeout, 2), Duration.minutes(2));

    const git = Effect.fn("Mirrors.git")(function* (
      args: ReadonlyArray<string>,
      cwd: string,
      env: Readonly<Record<string, string>> = {},
    ) {
      const name = `git ${args[0] ?? ""}`;
      const outcome = yield* runToCompletion({
        command: "git",
        args,
        cwd,
        env: { ...settings.baseEnv, GIT_TERMINAL_PROMPT: "0", ...env },
        timeout: settings.gitTimeout,
        onFailure: (reason) => new MirrorError({ message: `${name}: ${reason}` }),
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      if (outcome.exitCode !== 0) {
        return yield* new MirrorError({
          message: `${name} failed with exit code ${outcome.exitCode}: ${`${outcome.stderr}${outcome.stdout}`.trim()}`,
        });
      }
      return outcome.stdout.trim();
    });

    const mirrorDirOf = (repo: string) => path.join(settings.mirrorsRoot, mirrorName(repo));

    const locked = <A, E, R>(mirrorDir: string, effect: Effect.Effect<A, E, R>) =>
      mutex(
        mirrorDir,
        withFileLock({
          path: `${mirrorDir}.lock`,
          holder,
          staleAfter: LOCK_STALE_AFTER,
          waitAtMost,
          onFailure: (reason) => new MirrorError({ message: reason }),
          effect,
        }),
      ).pipe(Effect.provideService(FileSystem.FileSystem, fs));

    const fsError = (error: { readonly message: string }) =>
      new MirrorError({ message: error.message });

    /** Fetches `repo` into its mirror and clones that into `partial`; answers the commit of `ref`. */
    const fetchAndClone = (
      repo: string,
      ref: string | null,
      partial: string,
      token: Redacted.Redacted<string> | undefined,
    ) => {
      const mirrorDir = mirrorDirOf(repo);
      return locked(
        mirrorDir,
        Effect.gen(function* () {
          if (!(yield* fs.exists(mirrorDir).pipe(Effect.mapError(fsError)))) {
            yield* git(["init", "--bare", "--quiet", mirrorDir], settings.mirrorsRoot);
            // Never gc: a run's clone borrows the mirror's objects, even ones the remote dropped.
            yield* git(["config", "gc.auto", "0"], mirrorDir);
          }
          yield* git(
            ["fetch", "--prune", "--quiet", "--", repo, ...FETCH_REFSPECS],
            mirrorDir,
            tokenGitEnv(repo, token),
          );
          const commit = yield* git(
            [
              "rev-parse",
              "--verify",
              "--quiet",
              "--end-of-options",
              `${ref ?? DEFAULT_BRANCH_REF}^{commit}`,
            ],
            mirrorDir,
          ).pipe(
            Effect.mapError(
              () => new MirrorError({ message: `ref ${ref ?? "HEAD"} not found in ${repo}` }),
            ),
          );
          yield* git(
            ["clone", "--shared", "--no-checkout", "--quiet", "--", mirrorDir, partial],
            settings.mirrorsRoot,
          );
          return commit;
        }),
      );
    };

    const checkout: MirrorsShape["checkout"] = Effect.fn("Mirrors.checkout")(function* ({
      repo,
      ref,
      dir,
      partialDir: partial,
      token,
    }) {
      yield* Effect.forEach([dir, partial], (leftover) =>
        fs.remove(leftover, { recursive: true, force: true }).pipe(Effect.mapError(fsError)),
      );
      yield* Effect.forEach([settings.mirrorsRoot, path.dirname(dir)], (parent) =>
        fs.makeDirectory(parent, { recursive: true }).pipe(Effect.mapError(fsError)),
      );
      const commit = yield* fetchAndClone(repo, ref, partial, token);
      yield* git(["remote", "set-url", "origin", repo], partial);
      yield* git(["checkout", "--quiet", "--detach", commit], partial);
      yield* fs.rename(partial, dir).pipe(Effect.mapError(fsError));
    });

    return Mirrors.of({ mirrorDirOf, checkout });
  }),
);
