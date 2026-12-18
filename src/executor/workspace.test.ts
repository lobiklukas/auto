import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Automation } from "../domain/Automation.ts";
import { ExecutorSettings } from "./settings.ts";
import { claimedRun, testSettings } from "./testing.ts";
import { isGitRepo, Workspaces, WorkspacesLive } from "./workspace.ts";

const sh = Effect.fn("test.sh")(function* (cwd: string, command: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make("sh", ["-c", command], {
      cwd,
      env: {
        GIT_AUTHOR_NAME: "auto",
        GIT_AUTHOR_EMAIL: "auto@example.com",
        GIT_COMMITTER_NAME: "auto",
        GIT_COMMITTER_EMAIL: "auto@example.com",
      },
    }),
  );
  const [output, exitCode] = yield* Effect.all(
    [handle.all.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
    { concurrency: "unbounded" },
  );
  if (exitCode !== 0) return yield* Effect.die(new Error(`${command}: ${output}`));
  return output.trim();
}, Effect.scoped);

/** A git repo with `version` = 1 on the tag/branch `v1` and its sha, then `version` = 2 on main. */
const gitRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-git-" });
  yield* sh(dir, "git init -q -b main && echo 1 > version && git add . && git commit -qm one");
  const firstSha = yield* sh(dir, "git rev-parse HEAD");
  yield* sh(dir, "git branch v1 && echo 2 > version && git commit -qam two");
  return { url: `file://${dir}`, firstSha };
});

const automationFor = (repo: string, ref: string | null): Automation =>
  Schema.decodeUnknownSync(Automation)({ ...claimedRun({ repo }).automation, ref });

describe("Workspaces", () => {
  it.live("clones a git repo at its default branch, a branch, or a sha, and removes it after", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-work-" });
      const repo = yield* gitRepo;
      const workspaces = yield* Workspaces.pipe(
        Effect.provide(
          WorkspacesLive.pipe(Layer.provide(Layer.succeed(ExecutorSettings, testSettings(root)))),
        ),
      );
      const versionAt = (ref: string | null) =>
        Effect.scoped(
          Effect.gen(function* () {
            const lines: Array<string> = [];
            const workspace = yield* workspaces.prepare({
              run: claimedRun({ repo: repo.url }).run,
              automation: automationFor(repo.url, ref),
              log: (line) => Effect.sync(() => lines.push(line)),
            });
            const version = (yield* fs.readFileString(path.join(workspace.dir, "version"))).trim();
            return { version, dir: workspace.dir, lines };
          }),
        );

      const head = yield* versionAt(null);
      expect(head.version).toBe("2");
      expect(head.lines).toEqual([`cloning ${repo.url}`]);
      expect(yield* fs.exists(head.dir)).toBe(false);
      expect((yield* versionAt("v1")).version).toBe("1");
      expect((yield* versionAt(repo.firstSha)).version).toBe("1");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("uses a local directory in place and refuses a missing one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-local-" });
      const workspaces = yield* Workspaces.pipe(
        Effect.provide(
          WorkspacesLive.pipe(Layer.provide(Layer.succeed(ExecutorSettings, testSettings(root)))),
        ),
      );
      const prepare = (repo: string) =>
        workspaces
          .prepare({
            run: claimedRun({ repo }).run,
            automation: automationFor(repo, null),
            log: () => Effect.void,
          })
          .pipe(Effect.scoped);

      yield* fs.makeDirectory(`${root}/project`);
      expect((yield* prepare("project")).dir).toBe(`${root}/project`);
      const missing = yield* Effect.flip(prepare("nope"));
      expect(missing.message).toContain("repo path does not exist");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("passes a repo that looks like an option to git as a repository, not an option", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-work-" });
      const workspaces = yield* Workspaces.pipe(
        Effect.provide(
          WorkspacesLive.pipe(Layer.provide(Layer.succeed(ExecutorSettings, testSettings(root)))),
        ),
      );
      const repo = "--upload-pack=touch pwned.git";
      const error = yield* workspaces
        .prepare({
          run: claimedRun({ repo }).run,
          automation: automationFor(repo, null),
          log: () => Effect.void,
        })
        .pipe(Effect.scoped, Effect.flip);
      expect(error.message).toBe(
        `git clone failed with exit code 128: fatal: repository '${repo}' does not exist`,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("tells git URLs from local paths", () => {
    expect(isGitRepo("https://github.com/a/b")).toBe(true);
    expect(isGitRepo("git@github.com:a/b.git")).toBe(true);
    expect(isGitRepo("file:///tmp/repo")).toBe(true);
    expect(isGitRepo("examples/hello-auto")).toBe(false);
  });
});
