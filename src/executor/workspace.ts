/**
 * The workspace seam: where a run's repository is checked out. A local
 * directory is used in place. A git URL gets a checkout from the
 * repository's shared mirror (`Mirrors`), made on the run's first attempt and
 * kept as it is for the attempts that resume the run, since the workflow's
 * durable state may point into it.
 */
import { Context, Effect, FileSystem, Layer, Path, type Redacted, Schema } from "effect";
import type { Automation } from "../domain/Automation.ts";
import type { ClaimedRun } from "../domain/Executor.ts";
import { type MirrorError, Mirrors } from "./mirrors.ts";
import { runCheckoutDir } from "./runDirs.ts";
import { ExecutorSettings } from "./settings.ts";

export class WorkspaceError extends Schema.TaggedError<WorkspaceError>()("WorkspaceError", {
  message: Schema.String,
}) {}

export type Workspace = {
  readonly dir: string;
  /** The mirror a checkout borrows its git objects from; null for a local directory. */
  readonly mirrorDir: string | null;
};

export type WorkspacesShape = {
  readonly prepare: (input: {
    readonly claimed: ClaimedRun;
    /** A `system` log line for the run. */
    readonly log: (line: string) => Effect.Effect<void>;
  }) => Effect.Effect<Workspace, WorkspaceError | MirrorError>;
};

export class Workspaces extends Context.Service<Workspaces, WorkspacesShape>()(
  "auto/executor/Workspaces",
) {}

export const isGitRepo = (repo: string): boolean =>
  /^(https?:\/\/|git@|ssh:\/\/|file:\/\/)/.test(repo) || repo.endsWith(".git");

/** The secret that authenticates fetches of a private repository: `GIT_TOKEN`, else `GH_TOKEN`. */
export const gitTokenOf = (secrets: ClaimedRun["secrets"]): Redacted.Redacted<string> | undefined =>
  (
    secrets.find((secret) => secret.env === "GIT_TOKEN") ??
    secrets.find((secret) => secret.env === "GH_TOKEN")
  )?.value;

export const WorkspacesLive: Layer.Layer<
  Workspaces,
  never,
  ExecutorSettings | Mirrors | FileSystem.FileSystem | Path.Path
> = Layer.effect(
  Workspaces,
  Effect.gen(function* () {
    const settings = yield* ExecutorSettings;
    const mirrors = yield* Mirrors;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const checkout = Effect.fn("Workspaces.checkout")(function* (
      { run, automation, secrets, resume }: ClaimedRun,
      log: (line: string) => Effect.Effect<void>,
    ) {
      const dir = runCheckoutDir(path, settings.stateRoot, run.id);
      const mirrorDir = mirrors.mirrorDirOf(automation.repo);
      const made =
        resume &&
        (yield* fs
          .exists(dir)
          .pipe(
            Effect.mapError(
              (error) =>
                new WorkspaceError({ message: `could not inspect ${dir}: ${error.message}` }),
            ),
          ));
      if (made) {
        yield* log(`attempt ${run.attempt}: reusing the checkout ${dir} as it is`);
        return { dir, mirrorDir };
      }
      yield* log(
        `checking out ${automation.repo}${automation.ref === null ? "" : ` at ${automation.ref}`}`,
      );
      yield* mirrors.checkout({
        repo: automation.repo,
        ref: automation.ref,
        dir,
        token: gitTokenOf(secrets),
      });
      return { dir, mirrorDir };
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
      return { dir, mirrorDir: null };
    });

    return Workspaces.of({
      prepare: ({ claimed, log }) =>
        isGitRepo(claimed.automation.repo)
          ? checkout(claimed, log)
          : local(claimed.automation, log),
    });
  }),
);
