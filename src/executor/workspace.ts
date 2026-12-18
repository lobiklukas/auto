/**
 * The workspace seam: where a run's repository is checked out. A local
 * directory is used in place; a git URL is cloned into a directory of its own
 * for the attempt and removed when the attempt's scope closes.
 */
import {
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Path,
  Schema,
  type Scope,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { Automation } from "../domain/Automation.ts";
import type { Run } from "../domain/Run.ts";
import { ExecutorSettings } from "./settings.ts";

export class WorkspaceError extends Schema.TaggedError<WorkspaceError>()("WorkspaceError", {
  message: Schema.String,
}) {}

export type Workspace = { readonly dir: string };

export type WorkspacesShape = {
  readonly prepare: (input: {
    readonly run: Run;
    readonly automation: Automation;
    /** A `system` log line for the run. */
    readonly log: (line: string) => Effect.Effect<void>;
  }) => Effect.Effect<Workspace, WorkspaceError, Scope.Scope>;
};

export class Workspaces extends Context.Service<Workspaces, WorkspacesShape>()(
  "auto/executor/Workspaces",
) {}

export const isGitRepo = (repo: string): boolean =>
  /^(https?:\/\/|git@|ssh:\/\/|file:\/\/)/.test(repo) || repo.endsWith(".git");

/** `git clone --branch` takes a branch or tag; a commit needs a full clone and a checkout. */
const isCommitSha = (ref: string): boolean => /^[0-9a-f]{7,40}$/i.test(ref);

export const WorkspacesLive: Layer.Layer<
  Workspaces,
  never,
  ExecutorSettings | FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> = Layer.effect(
  Workspaces,
  Effect.gen(function* () {
    const settings = yield* ExecutorSettings;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const git = Effect.fn("Workspaces.git")(function* (args: ReadonlyArray<string>, cwd: string) {
      const outcome = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(
            ChildProcess.make("git", [...args], {
              cwd,
              env: { ...settings.baseEnv, GIT_TERMINAL_PROMPT: "0" },
              extendEnv: false,
            }),
          );
          const [output, exitCode] = yield* Effect.all(
            [handle.all.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
            { concurrency: "unbounded" },
          );
          return { output, exitCode: Number(exitCode) };
        }),
      ).pipe(
        Effect.mapError((error) => new WorkspaceError({ message: `git: ${error.message}` })),
        // Closing the scope on timeout kills git, so a hung clone cannot hold the slot forever.
        Effect.timeoutOrElse({
          duration: settings.gitTimeout,
          orElse: () =>
            Effect.fail(
              new WorkspaceError({
                message: `git ${args[0] ?? ""} timed out after ${Duration.format(settings.gitTimeout)}`,
              }),
            ),
        }),
      );
      if (outcome.exitCode !== 0) {
        return yield* new WorkspaceError({
          message: `git ${args[0] ?? ""} failed with exit code ${outcome.exitCode}: ${outcome.output.trim()}`,
        });
      }
    });

    const clone = Effect.fn("Workspaces.clone")(function* (
      run: Run,
      automation: Automation,
      log: (line: string) => Effect.Effect<void>,
    ) {
      const dir = path.join(settings.workRoot, `${run.id}-${run.attempt}`);
      yield* Effect.acquireRelease(
        fs
          .makeDirectory(dir, { recursive: true })
          .pipe(Effect.mapError((error) => new WorkspaceError({ message: error.message }))),
        () => fs.remove(dir, { recursive: true }).pipe(Effect.ignore),
      );
      yield* log(
        `cloning ${automation.repo}${automation.ref === null ? "" : ` at ${automation.ref}`}`,
      );
      if (automation.ref === null) {
        yield* git(["clone", "--depth", "1", automation.repo, "."], dir);
      } else if (isCommitSha(automation.ref)) {
        yield* git(["clone", automation.repo, "."], dir);
        yield* git(["checkout", "--detach", automation.ref], dir);
      } else {
        yield* git(
          ["clone", "--depth", "1", "--branch", automation.ref, automation.repo, "."],
          dir,
        );
      }
      return { dir };
    });

    const local = Effect.fn("Workspaces.local")(function* (
      automation: Automation,
      log: (line: string) => Effect.Effect<void>,
    ) {
      const dir = path.resolve(settings.repoRoot, automation.repo);
      const info = yield* fs
        .stat(dir)
        .pipe(
          Effect.mapError(
            () => new WorkspaceError({ message: `repo path does not exist: ${dir}` }),
          ),
        );
      if (info.type !== "Directory") {
        return yield* new WorkspaceError({ message: `repo path is not a directory: ${dir}` });
      }
      if (automation.ref !== null) {
        yield* log(`ref ${automation.ref} is ignored: ${automation.repo} is a local directory`);
      }
      return { dir };
    });

    return Workspaces.of({
      prepare: ({ run, automation, log }) =>
        isGitRepo(automation.repo) ? clone(run, automation, log) : local(automation, log),
    });
  }),
);
