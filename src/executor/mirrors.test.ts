import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, FileSystem, Layer, Redacted } from "effect";
import * as http from "node:http";
import { Mirrors, MirrorsLive, type MirrorsShape, tokenGitEnv } from "./mirrors.ts";
import { ExecutorSettings } from "./settings.ts";
import { gitRepo, sh, testSettings } from "./testing.ts";

const withMirrors = <A, E, R>(
  body: (mirrors: MirrorsShape, root: string) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-mirrors-" });
    return yield* Mirrors.pipe(
      Effect.flatMap((mirrors) => body(mirrors, root)),
      Effect.provide(
        MirrorsLive.pipe(Layer.provide(Layer.succeed(ExecutorSettings, testSettings(root)))),
      ),
    );
  });

/** An HTTP server that records each request's `authorization` header and answers 404. */
const recordingServer = Effect.acquireRelease(
  Effect.callback<{
    readonly url: string;
    readonly authorizations: Array<string>;
    readonly server: http.Server;
  }>((resume) => {
    const authorizations: Array<string> = [];
    const server = http.createServer((request, response) => {
      authorizations.push(request.headers.authorization ?? "");
      response.writeHead(404).end();
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resume(
        Effect.succeed({ url: `http://127.0.0.1:${port}/org/private.git`, authorizations, server }),
      );
    });
  }),
  ({ server }) =>
    Effect.callback<void>((resume) => {
      server.close(() => resume(Effect.void));
    }),
);

// Real git processes, slow under a loaded test run.
describe("Mirrors", { timeout: 30_000 }, () => {
  it.live(
    "authenticates a fetch with the token in a header that is never stored in the mirror",
    () =>
      withMirrors((mirrors, root) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const server = yield* recordingServer;
          const error = yield* mirrors
            .addWorktree({
              repo: server.url,
              ref: null,
              dir: `${root}/state/worktrees/run_0000000000000000000000000a`,
              token: Redacted.make("tok-secret-1"),
            })
            .pipe(Effect.flip);
          expect(error.message).toContain("git fetch failed");
          expect(server.authorizations).toContain(
            `Basic ${Buffer.from("x-access-token:tok-secret-1").toString("base64")}`,
          );
          const config = yield* fs.readFileString(`${mirrors.mirrorDirOf(server.url)}/config`);
          expect(config).not.toContain("extraheader");
          expect(config).not.toContain("tok-secret-1");
          expect(config).not.toContain(server.url);
        }),
      ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("sends a token only to an http(s) repository", () => {
    const token = Redacted.make("t");
    expect(tokenGitEnv("https://github.com/a/b.git", token)).toMatchObject({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.extraheader",
    });
    expect(tokenGitEnv("git@github.com:a/b.git", token)).toEqual({});
    expect(tokenGitEnv("https://github.com/a/b.git", undefined)).toEqual({});
  });

  it.live("waits for another worker's lock file on the mirror, then fetches", () =>
    withMirrors((mirrors, root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const repo = yield* gitRepo;
        const lock = `${mirrors.mirrorDirOf(repo.url)}.lock`;
        yield* fs.makeDirectory(`${root}/mirrors`, { recursive: true });
        yield* fs.writeFileString(lock, "other-worker\n");
        const done = yield* Deferred.make<void>();
        const dir = `${root}/state/worktrees/run_0000000000000000000000000a`;
        const fiber = yield* mirrors
          .addWorktree({ repo: repo.url, ref: null, dir, token: undefined })
          .pipe(Effect.andThen(Deferred.succeed(done, undefined)), Effect.forkScoped);

        yield* Effect.sleep("600 millis");
        expect(yield* Deferred.isDone(done)).toBe(false);
        expect(yield* fs.exists(dir)).toBe(false);

        yield* fs.remove(lock);
        yield* Fiber.join(fiber);
        expect((yield* fs.readFileString(`${dir}/version`)).trim()).toBe("2");
        expect(yield* fs.exists(lock)).toBe(false);
      }),
    ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(
    "serializes concurrent checkouts of one repo and prunes the records of removed worktrees",
    () =>
      withMirrors((mirrors, root) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const repo = yield* gitRepo;
          const dirs = ["a", "b", "c", "d"].map(
            (suffix) => `${root}/state/worktrees/run_0000000000000000000000000${suffix}`,
          );
          yield* Effect.forEach(
            dirs,
            (dir) => mirrors.addWorktree({ repo: repo.url, ref: "v1", dir, token: undefined }),
            { concurrency: "unbounded" },
          );
          for (const dir of dirs) {
            expect((yield* fs.readFileString(`${dir}/version`)).trim()).toBe("1");
          }
          const mirrorDir = mirrors.mirrorDirOf(repo.url);
          expect(yield* sh(mirrorDir, "git worktree list --porcelain | grep -c '^worktree '")).toBe(
            "5",
          );

          yield* fs.remove(dirs[0] ?? "", { recursive: true });
          yield* mirrors.pruneWorktrees;
          expect(yield* sh(mirrorDir, "git worktree list --porcelain | grep -c '^worktree '")).toBe(
            "4",
          );
        }),
      ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
