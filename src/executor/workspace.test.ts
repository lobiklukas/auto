import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path, Redacted, Schema } from "effect";
import { Automation } from "../domain/Automation.ts";
import { MirrorsLive } from "./mirrors.ts";
import { ExecutorSettings } from "./settings.ts";
import { claimedRun, gitRepo, sh, testSettings } from "./testing.ts";
import {
  gitTokenOf,
  isGitRepo,
  Workspaces,
  WorkspacesLive,
  type WorkspacesShape,
} from "./workspace.ts";

const automationFor = (repo: string, ref: string | null): Automation =>
  Schema.decodeUnknownSync(Automation)({ ...claimedRun({ repo }).automation, ref });

/** Runs `body` with the live `Workspaces` over a temp root (state dirs and mirrors under it). */
const withWorkspaces = <A, E, R>(
  body: (workspaces: WorkspacesShape, root: string) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-work-" });
    return yield* Workspaces.pipe(
      Effect.flatMap((workspaces) => body(workspaces, root)),
      Effect.provide(
        WorkspacesLive.pipe(
          Layer.provide(MirrorsLive),
          Layer.provide(Layer.succeed(ExecutorSettings, testSettings(root))),
        ),
      ),
    );
  });

// Real git processes, slow under a loaded test run.
describe("Workspaces", { timeout: 30_000 }, () => {
  it.live(
    "checks out a git repo's default branch, a branch, or a sha as a worktree of one mirror",
    () =>
      withWorkspaces((workspaces, root) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const repo = yield* gitRepo;
          const versionAt = (ref: string | null, runId: string) =>
            Effect.gen(function* () {
              const lines: Array<string> = [];
              const workspace = yield* workspaces.prepare({
                run: claimedRun({ repo: repo.url, runId }).run,
                automation: automationFor(repo.url, ref),
                secrets: [],
                log: (line) => Effect.sync(() => lines.push(line)),
              });
              const version = (yield* fs.readFileString(
                path.join(workspace.dir, "version"),
              )).trim();
              return { version, workspace, lines };
            });

          const head = yield* versionAt(null, "run_0000000000000000000000000a");
          expect(head.version).toBe("2");
          expect(head.lines).toEqual([`checking out ${repo.url}`]);
          expect(head.workspace.dir).toBe(`${root}/state/worktrees/run_0000000000000000000000000a`);
          const branch = yield* versionAt("v1", "run_0000000000000000000000000b");
          expect(branch.version).toBe("1");
          expect((yield* versionAt(repo.firstSha, "run_0000000000000000000000000c")).version).toBe(
            "1",
          );
          // One mirror for every run of the repo, and the worktrees are kept after prepare.
          expect(yield* fs.readDirectory(`${root}/mirrors`)).toHaveLength(1);
          expect(branch.workspace.mirrorDir).toBe(head.workspace.mirrorDir);
          expect(yield* fs.exists(head.workspace.dir)).toBe(true);
        }),
      ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(
    "reuses a run's worktree as it is when the run resumes, and fetches new commits for a new run",
    () =>
      withWorkspaces((workspaces) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const repo = yield* gitRepo;
          const prepare = (attempt: number, runId = "run_0000000000000000000000000a") =>
            Effect.gen(function* () {
              const lines: Array<string> = [];
              const workspace = yield* workspaces.prepare({
                run: claimedRun({ repo: repo.url, runId, attempt }).run,
                automation: automationFor(repo.url, null),
                secrets: [],
                log: (line) => Effect.sync(() => lines.push(line)),
              });
              return { dir: workspace.dir, lines };
            });

          const first = yield* prepare(1);
          yield* fs.writeFileString(`${first.dir}/progress`, "half done\n");
          yield* sh(repo.dir, "echo 3 > version && git commit -qam three");

          const resumed = yield* prepare(2);
          expect(resumed.dir).toBe(first.dir);
          expect(resumed.lines).toEqual([`attempt 2: reusing the worktree ${first.dir} as it is`]);
          expect(yield* fs.readFileString(`${first.dir}/progress`)).toBe("half done\n");
          expect((yield* fs.readFileString(`${first.dir}/version`)).trim()).toBe("2");

          const fresh = yield* prepare(1, "run_0000000000000000000000000b");
          expect((yield* fs.readFileString(`${fresh.dir}/version`)).trim()).toBe("3");
        }),
      ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("uses a local directory in place and refuses a missing one", () =>
    withWorkspaces((workspaces, root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const prepare = (repo: string) =>
          workspaces.prepare({
            run: claimedRun({ repo }).run,
            automation: automationFor(repo, null),
            secrets: [],
            log: () => Effect.void,
          });

        yield* fs.makeDirectory(`${root}/project`);
        expect(yield* prepare("project")).toEqual({ dir: `${root}/project`, mirrorDir: null });
        const missing = yield* Effect.flip(prepare("nope"));
        expect(missing.message).toContain("repo path does not exist");
      }),
    ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("passes a repo that looks like an option to git as a repository, not an option", () =>
    withWorkspaces((workspaces, root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const repo = "--upload-pack=touch pwned.git";
        const error = yield* workspaces
          .prepare({
            run: claimedRun({ repo }).run,
            automation: automationFor(repo, null),
            secrets: [],
            log: () => Effect.void,
          })
          .pipe(Effect.flip);
        expect(error.message).toBe(
          `git fetch failed with exit code 128: fatal: strange pathname '${repo}' blocked`,
        );
        expect(yield* fs.exists(`${root}/pwned`)).toBe(false);
      }),
    ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("tells git URLs from local paths", () => {
    expect(isGitRepo("https://github.com/a/b")).toBe(true);
    expect(isGitRepo("git@github.com:a/b.git")).toBe(true);
    expect(isGitRepo("file:///tmp/repo")).toBe(true);
    expect(isGitRepo("examples/hello-auto")).toBe(false);
  });

  it("authenticates fetches with GIT_TOKEN, else GH_TOKEN", () => {
    const secret = (env: string, value: string) => ({ env, value: Redacted.make(value) });
    const tokenOf = (secrets: ReadonlyArray<ReturnType<typeof secret>>) => {
      const token = gitTokenOf(secrets);
      return token === undefined ? undefined : Redacted.value(token);
    };
    expect(tokenOf([secret("GH_TOKEN", "gh"), secret("GIT_TOKEN", "git")])).toBe("git");
    expect(tokenOf([secret("GH_TOKEN", "gh")])).toBe("gh");
    expect(tokenOf([secret("OTHER", "x")])).toBeUndefined();
  });
});
