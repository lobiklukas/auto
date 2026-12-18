/**
 * The container runtime against the real Docker daemon (skipped without one):
 * examples/hello-auto in `oven/bun:1.4.5`; examples/compose-auto, which
 * starts a compose project through the socket and leaves it for cleanup; and
 * a git repository's checkout committed to in an image built from its
 * Dockerfile, with a cache volume.
 *
 * The run dirs live under the repository's `.tmp/`, since the container mounts
 * them at their host paths and a VM-backed daemon (colima, Docker Desktop)
 * shares only some host directories.
 */
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mintRunId } from "../src/core/ids.ts";
import { DockerCli, DockerCliLive } from "../src/executor/docker/cli.ts";
import { cacheMount } from "../src/executor/docker/containerArgs.ts";
import { executeRun } from "../src/executor/execute.ts";
import {
  claimedRun,
  executorLayer,
  fakeExecutorClient,
  finishes,
  sh,
  shippedText,
  testSettings,
} from "../src/executor/testing.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const dockerAvailable = spawnSync("docker", ["version"], { stdio: "ignore" }).status === 0;

/** The worker's env as `main.ts` builds it: its own, without `AUTO_*` (it keeps DOCKER_HOST, HOME, PATH). */
const workerEnv = Object.fromEntries(
  Object.entries(process.env).flatMap(([key, value]) =>
    value === undefined || key.startsWith("AUTO_") ? [] : [[key, value]],
  ),
);

/** Executes one run of `repo`'s `autoDir` with the real docker CLI; answers the client's calls. */
const executeInDocker = (options: {
  readonly repo: string;
  readonly autoDir: string;
  readonly env?: ReadonlyArray<{ readonly key: string; readonly value: string }>;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tmp = path.join(REPO_ROOT, ".tmp");
    yield* fs.makeDirectory(tmp, { recursive: true });
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-docker-", directory: tmp });
    const runId = yield* mintRunId;
    const claimed = claimedRun({ ...options, runId, event: { name: "docker" } });
    const client = yield* fakeExecutorClient();
    const settings = testSettings(root, {
      repoRoot: REPO_ROOT,
      baseEnv: workerEnv,
      containerUser: `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
      imageTimeout: Duration.minutes(5),
    });
    const leftovers = yield* Effect.gen(function* () {
      yield* executeRun(claimed, 0, yield* Clock.currentTimeMillis);
      const docker = yield* DockerCli;
      const list = (args: ReadonlyArray<string>) =>
        docker.run(args).pipe(Effect.map((stdout) => stdout.trim()));
      const project = `label=com.docker.compose.project=auto-${runId}`;
      return {
        containers: yield* list(["ps", "--all", "--quiet", "--filter", `label=auto.run=${runId}`]),
        composed: yield* list(["ps", "--all", "--quiet", "--filter", project]),
        volumes: yield* list(["volume", "ls", "--quiet", "--filter", project]),
        networks: yield* list(["network", "ls", "--quiet", "--filter", project]),
      };
    }).pipe(Effect.provide(executorLayer(settings, client.layer, DockerCliLive)));
    return { runId, root, calls: yield* client.calls, leftovers };
  });

/**
 * A workflow that commits on a branch of its own, tries to write into the
 * mirror it borrows objects from, and writes into its cache volume.
 */
const COMMITTING_WORKFLOW = `set -e
# A VM-backed daemon (colima, Docker Desktop) shows the host's files under another owner.
git config --global --add safe.directory '*'
git config --global user.email auto@example.com
git config --global user.name auto
git checkout -q -b fix
echo fixed > version
git commit -qam fix
echo "branch=$(git branch --show-current) origin=$(git remote get-url origin) main=$(git rev-parse --short origin/main)"
if touch "$(cat .git/objects/info/alternates)/probe" 2>/dev/null; then echo mirror=writable; else echo mirror=read-only; fi
touch /cache/written && echo cache=writable
`;

const CACHE = "work";

/** A git repository whose \`.auto\` builds an image with git and runs COMMITTING_WORKFLOW in it. */
const committingRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tmp = path.join(REPO_ROOT, ".tmp");
  yield* fs.makeDirectory(tmp, { recursive: true });
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-docker-repo-", directory: tmp });
  yield* fs.makeDirectory(path.join(dir, ".auto"));
  yield* fs.writeFileString(
    path.join(dir, ".auto", "Dockerfile"),
    "FROM alpine:3.22\nRUN apk add --no-cache git\n",
  );
  yield* fs.writeFileString(path.join(dir, ".auto", "workflow.sh"), COMMITTING_WORKFLOW);
  yield* fs.writeFileString(
    path.join(dir, ".auto", "auto.config.mjs"),
    `export default ${JSON.stringify({ runtime: "container", dockerfile: ".auto/Dockerfile", cache: [`${CACHE}:/cache`], run: "sh .auto/workflow.sh" })};\n`,
  );
  yield* sh(dir, "git init -q -b main && echo 1 > version && git add . && git commit -qm one");
  return { dir, url: `file://${dir}` };
});

const nothingLeft = { containers: "", composed: "", volumes: "", networks: "" };

describe.skipIf(!dockerAvailable)("container runtime on Docker", () => {
  it.live(
    "runs examples/hello-auto in oven/bun:1.4.5 and removes its container",
    () =>
      Effect.gen(function* () {
        const { runId, calls, leftovers } = yield* executeInDocker({
          repo: "examples/hello-auto",
          autoDir: ".auto-container",
          env: [{ key: "GREETING", value: "hola" }],
        });
        expect(finishes(calls).map((call) => call.outcome)).toEqual([
          { status: "succeeded", exitCode: 0, error: null },
        ]);
        expect(shippedText(calls, "stdout")).toContain("hola, docker!\n");
        expect(shippedText(calls, "stdout")).toContain(`run=${runId}`);
        expect(shippedText(calls, "system")).toContain(`starting container auto-${runId}-1`);
        expect(leftovers).toEqual(nothingLeft);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    300_000,
  );

  it.live(
    "lets a docker: true run start a compose project, and removes it with its volume and network",
    () =>
      Effect.gen(function* () {
        const { runId, calls, leftovers } = yield* executeInDocker({
          repo: "examples/compose-auto",
          autoDir: ".auto",
        });
        expect(finishes(calls).map((call) => call.outcome.status)).toEqual(["succeeded"]);
        expect(shippedText(calls, "stdout")).toContain("sleeper running\n");
        expect(shippedText(calls, "stdout")).toContain(`started compose project auto-${runId}\n`);
        expect(leftovers).toEqual(nothingLeft);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    300_000,
  );

  it.live(
    "commits in a git repository's checkout from a built image, with the mirror read-only",
    () =>
      Effect.gen(function* () {
        const repo = yield* committingRepo;
        const { runId, root, calls, leftovers } = yield* executeInDocker({
          repo: repo.url,
          autoDir: ".auto",
        });
        expect(finishes(calls).map((call) => call.outcome.status)).toEqual(["succeeded"]);
        const main = yield* sh(repo.dir, "git rev-parse --short HEAD");
        expect(shippedText(calls, "stdout")).toContain(
          `branch=fix origin=${repo.url} main=${main}\nmirror=read-only\ncache=writable\n`,
        );
        const image = /starting container \S+ from (auto-image:\S+)/.exec(
          shippedText(calls, "system"),
        )?.[1];
        expect(image).toBeDefined();
        // The built image and the cache volume are what a run keeps by design: the test removes them.
        yield* sh(REPO_ROOT, `docker image rm --force ${image}`);
        const { volume } = cacheMount(
          claimedRun({ repo: repo.url }).automation.id,
          `${CACHE}:/cache`,
        );
        yield* sh(REPO_ROOT, `docker volume rm ${volume}`);
        const checkout = `${root}/state/checkouts/${runId}`;
        expect(yield* sh(checkout, "git log -1 --format=%s fix")).toBe("fix");
        expect(leftovers).toEqual(nothingLeft);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    300_000,
  );
});
