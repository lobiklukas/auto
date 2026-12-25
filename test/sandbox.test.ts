/**
 * The sandbox runtime against a real Kubernetes cluster. Opt-in only: set
 * `AUTO_TEST_SANDBOX_CONTEXT` to the kubectl context of a throwaway cluster
 * (e.g. `kind-auto-sandbox`, see deploy/gke/README.md) whose namespace
 * `AUTO_TEST_SANDBOX_NAMESPACE` (default `auto-sandbox`) exists. kind has no
 * gVisor, so the runtime class defaults to `none` here
 * (`AUTO_TEST_SANDBOX_RUNTIME_CLASS=gvisor` on a GKE cluster).
 *
 * Without the variable nothing here runs, and nothing ever uses kubectl's
 * current context.
 */
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Clock, Duration, Effect, FileSystem, Path } from "effect";
import { fileURLToPath } from "node:url";
import { mintRunId } from "../src/core/ids.ts";
import { executeRun } from "../src/executor/execute.ts";
import { Kubectl, KubectlLive, text } from "../src/executor/kube/cli.ts";
import type { SandboxSettings } from "../src/executor/kube/settings.ts";
import {
  claimedRun,
  executorLayer,
  fakeExecutorClient,
  finishes,
  gitRepo,
  sh,
  shippedText,
  testSettings,
} from "../src/executor/testing.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const CONTEXT = process.env["AUTO_TEST_SANDBOX_CONTEXT"] ?? "";
const NAMESPACE = process.env["AUTO_TEST_SANDBOX_NAMESPACE"] ?? "auto-sandbox";
const RUNTIME_CLASS = process.env["AUTO_TEST_SANDBOX_RUNTIME_CLASS"] ?? "none";

const SANDBOX: SandboxSettings = {
  namespace: NAMESPACE,
  context: CONTEXT,
  runtimeClass: RUNTIME_CLASS === "none" ? null : RUNTIME_CLASS,
  startTimeout: Duration.minutes(5),
  cpu: "250m",
  memory: "256Mi",
  disk: "1Gi",
  kubectlTimeout: Duration.minutes(1),
  copyTimeout: Duration.minutes(5),
};

const workerEnv = Object.fromEntries(
  Object.entries(process.env).flatMap(([key, value]) =>
    value === undefined || key.startsWith("AUTO_") ? [] : [[key, value]],
  ),
);

/** Executes one run with the real kubectl; answers the client's calls and the run's pods left after it. */
const executeInCluster = (options: {
  readonly repo: string;
  readonly autoDir: string;
  readonly env?: ReadonlyArray<{ readonly key: string; readonly value: string }>;
  readonly secrets?: ReadonlyArray<{ readonly env: string; readonly value: string }>;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-sandbox-live-" });
    const runId = yield* mintRunId;
    const client = yield* fakeExecutorClient();
    const settings = testSettings(root, {
      repoRoot: REPO_ROOT,
      baseEnv: workerEnv,
      sandbox: SANDBOX,
    });
    const leftovers = yield* Effect.gen(function* () {
      yield* executeRun(
        claimedRun({ ...options, runId, event: { name: "kind" } }),
        0,
        yield* Clock.currentTimeMillis,
      );
      const kubectl = yield* Kubectl;
      const scope = ["--context", CONTEXT, "--namespace", NAMESPACE];
      yield* kubectl.run([
        ...scope,
        "wait",
        "--for=delete",
        "pod",
        "--selector",
        `auto.run=${runId}`,
        "--timeout=60s",
      ]);
      return text(
        yield* kubectl.run([
          ...scope,
          "get",
          "pods",
          "--selector",
          `auto.run=${runId}`,
          "--output",
          "name",
        ]),
      ).trim();
    }).pipe(Effect.provide(executorLayer(settings, client.layer, undefined, KubectlLive)));
    return { runId, root, calls: yield* client.calls, leftovers };
  });

/** A git repository whose `.auto` checks the pod's view of the workspace, the env and the state dir. */
const probingRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repo = yield* gitRepo;
  yield* fs.makeDirectory(path.join(repo.dir, ".auto"));
  yield* fs.writeFileString(
    path.join(repo.dir, ".auto", "auto.config.mjs"),
    `export default ${JSON.stringify({ runtime: "sandbox", image: "alpine:3.22", run: "sh .auto/workflow.sh", timeout: "2m" })};\n`,
  );
  yield* fs.writeFileString(
    path.join(repo.dir, ".auto", "workflow.sh"),
    `set -e
test "$(pwd)" = "$AUTO_WORKDIR"
test -d "$(cat .git/objects/info/alternates)"
echo "version=$(cat version) lines=$(printf '%s\\n' "$MULTI" | wc -l | tr -d ' ') user=$(id -u)"
mkdir -p "$AUTO_STATE_DIR/steps"
printf 1 > "$AUTO_STATE_DIR/steps/probe.json"
ln -s /etc/passwd "$AUTO_STATE_DIR/leak"
printf '{"done":true}' > "$AUTO_STATE_DIR/result.json"
`,
  );
  yield* sh(repo.dir, "git add .auto && git commit -qm auto");
  return repo;
});

describe.skipIf(CONTEXT === "")("sandbox runtime on a cluster", () => {
  it.live(
    "runs examples/hello-auto in a pod and deletes it",
    () =>
      Effect.gen(function* () {
        const { runId, calls, leftovers } = yield* executeInCluster({
          repo: "examples/hello-auto",
          autoDir: ".auto-sandbox",
          env: [{ key: "GREETING", value: "hola" }],
        });
        expect(finishes(calls).map((call) => call.outcome)).toEqual([
          { status: "succeeded", exitCode: 0, error: null, result: null },
        ]);
        expect(shippedText(calls, "stdout")).toContain("hola, kind!\n");
        expect(shippedText(calls, "stdout")).toContain(`run=${runId}`);
        expect(leftovers).toBe("");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    600_000,
  );

  it.live(
    "copies a git checkout with its mirror in, passes the env, and copies the state back",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const repo = yield* probingRepo;
        const { runId, root, calls, leftovers } = yield* executeInCluster({
          repo: repo.url,
          autoDir: ".auto",
          env: [{ key: "MULTI", value: "line-one\nline-two" }],
        });
        expect(shippedText(calls, "stderr")).toBe("");
        expect(finishes(calls).map((call) => call.outcome)).toEqual([
          { status: "succeeded", exitCode: 0, error: null, result: { done: true } },
        ]);
        expect(shippedText(calls, "stdout")).toContain("version=2 lines=2 user=0\n");
        const stateDir = `${root}/state/${runId}`;
        expect(yield* fs.readFileString(`${stateDir}/steps/probe.json`)).toBe("1");
        expect(yield* fs.exists(`${stateDir}/leak`)).toBe(false);
        expect(leftovers).toBe("");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    600_000,
  );
});
