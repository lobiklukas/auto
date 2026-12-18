/**
 * The container runtime against the real Docker daemon (skipped without one):
 * examples/hello-auto in `oven/bun:1.4.5`, and examples/compose-auto, which
 * starts a compose project through the socket and leaves it for cleanup.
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
import { executeRun } from "../src/executor/execute.ts";
import {
  claimedRun,
  executorLayer,
  fakeExecutorClient,
  finishes,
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
    return { runId, calls: yield* client.calls, leftovers };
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
});
