/**
 * One bare mirror per git repository URL under the mirrors root, and a
 * detached `git worktree` per run. A mirror is fetched and changed under a
 * lock: an in-process mutex, plus a lock file for the other workers sharing
 * the disk. The repository URL and any token are passed to each command and
 * never stored in the mirror's config.
 */
import { Context, Duration, Effect, FileSystem, Layer, Path, Redacted, Schema } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { createHash } from "node:crypto";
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

export type MirrorsShape = {
  /** The mirror directory of a repository URL. */
  readonly mirrorDirOf: (repo: string) => string;
  /**
   * Fetches `repo` into its mirror, then adds a detached worktree of `ref`
   * (the default branch when null) at `dir`. A `token` authenticates an
   * http(s) fetch for that one command.
   */
  readonly addWorktree: (input: {
    readonly repo: string;
    readonly ref: string | null;
    readonly dir: string;
    readonly token: Redacted.Redacted<string> | undefined;
  }) => Effect.Effect<void, MirrorError>;
  /** `git worktree prune` in every mirror, so removed worktrees leave no records. */
  readonly pruneWorktrees: Effect.Effect<void>;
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
    // A holder runs at most a fetch and a worktree add, each within the git timeout.
    const staleAfter = Duration.sum(Duration.times(settings.gitTimeout, 2), Duration.minutes(1));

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
          holder: settings.workerId,
          staleAfter,
          waitAtMost: Duration.sum(staleAfter, Duration.minutes(1)),
          onFailure: (reason) => new MirrorError({ message: reason }),
          effect,
        }),
      ).pipe(Effect.provideService(FileSystem.FileSystem, fs));

    const fsError = (error: { readonly message: string }) =>
      new MirrorError({ message: error.message });

    const addWorktree: MirrorsShape["addWorktree"] = Effect.fn("Mirrors.addWorktree")(function* ({
      repo,
      ref,
      dir,
      token,
    }) {
      const mirrorDir = mirrorDirOf(repo);
      yield* fs
        .makeDirectory(settings.mirrorsRoot, { recursive: true })
        .pipe(Effect.mapError(fsError));
      yield* locked(
        mirrorDir,
        Effect.gen(function* () {
          if (!(yield* fs.exists(mirrorDir).pipe(Effect.mapError(fsError)))) {
            yield* git(["init", "--bare", "--quiet", mirrorDir], settings.mirrorsRoot);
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
          // A worktree left half-made by a crash is replaced.
          yield* fs.remove(dir, { recursive: true }).pipe(Effect.ignore);
          yield* git(["worktree", "prune"], mirrorDir);
          yield* fs
            .makeDirectory(path.dirname(dir), { recursive: true })
            .pipe(Effect.mapError(fsError));
          yield* git(["worktree", "add", "--detach", "--quiet", dir, commit], mirrorDir);
        }),
      );
    });

    const pruneWorktrees = Effect.gen(function* () {
      const names = yield* fs
        .readDirectory(settings.mirrorsRoot)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      yield* Effect.forEach(
        names.filter((name) => name.endsWith(".git")),
        (name) => {
          const mirrorDir = path.join(settings.mirrorsRoot, name);
          return locked(mirrorDir, git(["worktree", "prune"], mirrorDir)).pipe(
            Effect.catch((error) => Effect.logWarning(`could not prune ${name}: ${error.message}`)),
          );
        },
        { discard: true },
      );
    });

    return Mirrors.of({ mirrorDirOf, addWorktree, pruneWorktrees });
  }),
);
