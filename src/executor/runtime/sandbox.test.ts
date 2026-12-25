import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Clock, Duration, Effect, FileSystem, Result } from "effect";
import type { ClaimedRun } from "../../domain/Executor.ts";
import { executeRun } from "../execute.ts";
import {
  type KubectlCall,
  type KubectlStreamReply,
  fakeKubectl,
  stdinText,
} from "../kube/testing.ts";
import type { SandboxSettings } from "../kube/settings.ts";
import { STEP_SCRIPT, WRITE_ENV_SCRIPT } from "../kube/pod.ts";
import { parseTar } from "../kube/untar.ts";
import {
  claimedRun,
  executorLayer,
  fakeExecutorClient,
  finishes,
  type HeartbeatReply,
  sh,
  shippedText,
  testSettings,
  workflowRepo,
} from "../testing.ts";

const RUN_ID = "run_0000000000000000000000000a";
const POD = "auto-run-0000000000000000000000000a-1";
const SCOPE = ["--context", "kind-test", "--namespace", "auto-sandbox"];

const SANDBOX: SandboxSettings = {
  namespace: "auto-sandbox",
  context: "kind-test",
  runtimeClass: "gvisor",
  startTimeout: Duration.seconds(5),
  cpu: "1",
  memory: "2Gi",
  disk: "10Gi",
  kubectlTimeout: Duration.seconds(10),
  copyTimeout: Duration.seconds(10),
};

const RUNNING_POD = JSON.stringify({
  status: {
    phase: "Running",
    containerStatuses: [{ name: "sandbox", ready: true, state: { running: {} } }],
  },
});

const sandboxRepo = (config: {
  readonly run: string;
  readonly setup?: string;
  readonly timeout?: string;
}) => workflowRepo({ runtime: "sandbox", image: "oven/bun:1.4.5", ...config });

/** The pod's `AUTO_STATE_DIR` as `tar` in the pod would write it: made by the host's tar from a script. */
const stateArchive = (script: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-pod-state-" });
    yield* sh(
      dir,
      `mkdir state && cd state && ${script} && COPYFILE_DISABLE=1 tar -cf ../state.tar .`,
    );
    return yield* fs.readFile(`${dir}/state.tar`);
  });

const isCopyBack = (args: ReadonlyArray<string>) => args.includes("-cf") && args.includes("tar");

/** Runs one claimed run against a fake kubectl; returns the client's and kubectl's calls. */
const execute = (
  claimed: ClaimedRun,
  options: {
    readonly pod?: string;
    readonly state?: Uint8Array;
    readonly exec?: (command: string) => KubectlStreamReply;
    readonly heartbeat?: (beat: number) => HeartbeatReply;
    readonly sandbox?: SandboxSettings | null;
    readonly root?: string;
  } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = options.root ?? (yield* fs.makeTempDirectoryScoped({ prefix: "auto-sandbox-" }));
    const client = yield* fakeExecutorClient({ heartbeat: options.heartbeat });
    const kubectl = yield* fakeKubectl({
      answer: (call) => {
        if (call.args.includes("get") && call.args.includes("pod")) {
          return Effect.succeed(options.pod ?? RUNNING_POD);
        }
        if (isCopyBack(call.args)) return Effect.succeed(options.state ?? new Uint8Array(1024));
        return undefined;
      },
      stream: (args) =>
        options.exec?.(args.at(-1) ?? "") ?? { _tag: "Exit", lines: [], exitCode: 0 },
    });
    const settings = testSettings(root, {
      sandbox: options.sandbox === undefined ? SANDBOX : options.sandbox,
    });
    yield* executeRun(claimed, 0, yield* Clock.currentTimeMillis).pipe(
      Effect.provide(executorLayer(settings, client.layer, undefined, kubectl.layer)),
    );
    return { calls: yield* client.calls, kubectl: yield* kubectl.calls, root };
  });

const line = (call: KubectlCall) => call.args.join(" ");

describe("sandbox runtime", () => {
  it.live(
    "starts one GKE Sandbox pod, copies the workspace in, runs the steps in it, copies the state back, then deletes it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const repo = yield* sandboxRepo({ setup: "bun install", run: "bun run .auto/workflow.ts" });
        yield* fs.writeFileString(`${repo}/hello.txt`, "hi");
        const state = yield* stateArchive(
          `printf '{"answer":42}' > result.json && mkdir steps && printf 1 > steps/a.json && ln -s /etc/passwd leak`,
        );
        const { calls, kubectl, root } = yield* execute(
          claimedRun({
            repo,
            runId: RUN_ID,
            env: [{ key: "GREETING", value: "hola\nmundo" }],
            secrets: [{ env: "API_KEY", value: "k-123" }],
          }),
          {
            state,
            exec: (command) => ({
              _tag: "Exit",
              lines: [
                { stream: "stdout", text: `ran ${command}\n` },
                { stream: "stderr", text: "command terminated with exit code 0\n" },
              ],
              exitCode: 0,
            }),
          },
        );
        const stateDir = `${root}/state/${RUN_ID}`;

        expect(finishes(calls).map((call) => call.outcome)).toEqual([
          { status: "succeeded", exitCode: 0, error: null, result: { answer: 42 } },
        ]);
        expect(shippedText(calls, "stdout")).toBe(
          "ran bun install\nran bun run .auto/workflow.ts\n",
        );
        expect(shippedText(calls, "stderr")).toBe("");
        expect(shippedText(calls, "system")).toContain(
          `starting pod ${POD} from oven/bun:1.4.5 (runtime class gvisor)`,
        );

        // Every call is scoped to the configured context and namespace.
        expect(kubectl.every((call) => call.args.slice(0, 4).join(" ") === SCOPE.join(" "))).toBe(
          true,
        );
        const lines = kubectl.map((call) => line(call).slice(SCOPE.join(" ").length + 1));
        const steps = lines.filter((entry) =>
          entry.startsWith(`exec ${POD} -c sandbox -- sh -c ${STEP_SCRIPT}`),
        );
        expect(steps).toEqual([
          `exec ${POD} -c sandbox -- sh -c ${STEP_SCRIPT} auto-step ${repo} bun install`,
          `exec ${POD} -c sandbox -- sh -c ${STEP_SCRIPT} auto-step ${repo} bun run .auto/workflow.ts`,
        ]);
        const order = [
          `delete pod --selector auto.run=${RUN_ID} --ignore-not-found --wait=true`,
          "create --filename -",
          `get pod ${POD} --output json`,
          `exec -i ${POD} -c sandbox -- tar -C ${repo} -xof -`,
          `exec -i ${POD} -c sandbox -- sh -c ${WRITE_ENV_SCRIPT}`,
          steps[0] ?? "",
          steps[1] ?? "",
          `exec ${POD} -c sandbox -- tar -C ${stateDir} -cf - .`,
          `delete pod --selector auto.run=${RUN_ID} --ignore-not-found --wait=false`,
        ];
        expect(lines.filter((entry) => order.includes(entry))).toEqual(order);

        // The pod: GKE Sandbox, labelled, with the workspace and state dir at their host paths.
        const created = kubectl.find((call) => call.args.includes("create"));
        const manifest: unknown = JSON.parse(created === undefined ? "{}" : stdinText(created));
        expect(manifest).toMatchObject({
          kind: "Pod",
          metadata: { name: POD, namespace: "auto-sandbox", labels: { "auto.run": RUN_ID } },
          spec: {
            runtimeClassName: "gvisor",
            automountServiceAccountToken: false,
            containers: [
              {
                image: "oven/bun:1.4.5",
                volumeMounts: expect.arrayContaining([
                  expect.objectContaining({ mountPath: repo }),
                  expect.objectContaining({ mountPath: stateDir }),
                ]),
              },
            ],
          },
        });

        // The workspace reaches the pod as a tar on stdin.
        const copied = kubectl.find((call) => line(call).endsWith(`tar -C ${repo} -xof -`));
        const archive = parseTar(copied?.stdin ?? new Uint8Array());
        if (Result.isFailure(archive)) return expect.unreachable(archive.failure);
        expect(archive.success.map((entry) => entry.path)).toEqual(
          expect.arrayContaining(["hello.txt", ".auto/auto.config.mjs"]),
        );

        // The env, secrets and line breaks included, goes over stdin only.
        const envWrite = kubectl.find((call) => line(call).endsWith(WRITE_ENV_SCRIPT));
        const envFile = envWrite === undefined ? "" : stdinText(envWrite);
        expect(envFile).toContain("export API_KEY='k-123'\n");
        expect(envFile).toContain("export GREETING='hola\nmundo'\n");
        expect(envFile).toContain(`export AUTO_STATE_DIR='${stateDir}'\n`);
        expect(envFile).toContain("export AUTO_RUNTIME='sandbox'\n");
        expect(envFile).not.toContain("PATH=");
        expect(kubectl.map(line).join("\n")).not.toContain("k-123");

        // The state came back: files and directories, not the symlink.
        expect(yield* fs.readFileString(`${stateDir}/steps/a.json`)).toBe("1");
        expect(yield* fs.exists(`${stateDir}/leak`)).toBe(false);
        expect(shippedText(calls, "system")).toContain(
          "copied AUTO_STATE_DIR back without 1 entries that are not regular files or directories",
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(
    "reports a step's exit code and keeps the host's state when the pod's cannot be read",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-sandbox-" });
        const stateDir = `${root}/state/${RUN_ID}`;
        yield* fs.makeDirectory(`${stateDir}/steps`, { recursive: true });
        yield* fs.writeFileString(`${stateDir}/steps/kept.json`, "1");
        const repo = yield* sandboxRepo({ run: "exit 3" });
        const { calls, kubectl } = yield* execute(claimedRun({ repo, runId: RUN_ID }), {
          root,
          state: new TextEncoder().encode("not a tar archive".padEnd(1024, "!")),
          exec: () => ({ _tag: "Exit", lines: [], exitCode: 3 }),
        });
        // The host's state went into the pod first, so a step can read what an earlier attempt saved.
        const stateIn = kubectl.find((call) => line(call).endsWith(`tar -C ${stateDir} -xof -`));
        const stateArchiveIn = parseTar(stateIn?.stdin ?? new Uint8Array());
        expect(
          Result.isSuccess(stateArchiveIn) && stateArchiveIn.success.map((entry) => entry.path),
        ).toEqual(["steps", "steps/kept.json"]);
        expect(finishes(calls).map((call) => call.outcome)).toEqual([
          { status: "failed", exitCode: 3, error: "workflow exited with code 3", result: null },
        ]);
        expect(shippedText(calls, "system")).toContain(
          `could not copy AUTO_STATE_DIR back from pod ${POD}, keeping the worker's copy: not a tar archive`,
        );
        expect(yield* fs.readFileString(`${stateDir}/steps/kept.json`)).toBe("1");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("fails at once on an image the cluster cannot pull, and deletes the pod", () =>
    Effect.gen(function* () {
      const repo = yield* sandboxRepo({ run: "true" });
      const { calls, kubectl } = yield* execute(claimedRun({ repo, runId: RUN_ID }), {
        pod: JSON.stringify({
          status: {
            phase: "Pending",
            containerStatuses: [
              {
                name: "sandbox",
                state: { waiting: { reason: "ImagePullBackOff", message: "image not found" } },
              },
            ],
          },
        }),
      });
      expect(finishes(calls).map((call) => call.outcome.error)).toEqual([
        `pod ${POD} could not start: ImagePullBackOff: image not found`,
      ]);
      const lines = kubectl.map(line);
      expect(lines.some((entry) => entry.includes(" exec "))).toBe(false);
      expect(lines.at(-1)).toContain("--wait=false");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("copies the state back and deletes the pod when the run is cancelled or times out", () =>
    Effect.gen(function* () {
      const state = yield* stateArchive(`printf '"partial"' > result.json`);
      let started = false;
      const hang = (): KubectlStreamReply => {
        started = true;
        return { _tag: "Hang" };
      };
      const cancelledRepo = yield* sandboxRepo({ run: "sleep 30" });
      const cancelled = yield* execute(
        claimedRun({ repo: cancelledRepo, runId: RUN_ID, leaseMs: 300 }),
        {
          state,
          exec: hang,
          heartbeat: () => (started ? "cancel" : "ok"),
        },
      );
      expect(finishes(cancelled.calls).map((call) => call.outcome)).toEqual([
        { status: "cancelled", exitCode: null, error: null, result: "partial" },
      ]);
      const lines = cancelled.kubectl.map(line);
      expect(lines.findIndex((entry) => isCopyBack(entry.split(" ")))).toBeLessThan(
        lines.findLastIndex((entry) => entry.includes("--wait=false")),
      );

      const timedRepo = yield* sandboxRepo({ run: "sleep 30", timeout: "300ms" });
      const timed = yield* execute(claimedRun({ repo: timedRepo, runId: RUN_ID }), {
        state,
        exec: hang,
      });
      expect(finishes(timed.calls).map((call) => call.outcome)).toEqual([
        {
          status: "failed",
          exitCode: null,
          error: "workflow timed out after 300ms",
          result: "partial",
        },
      ]);
      expect(timed.kubectl.map(line).at(-1)).toContain("--wait=false");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("refuses runtime sandbox on a worker without sandbox settings", () =>
    Effect.gen(function* () {
      const repo = yield* sandboxRepo({ run: "true" });
      const { calls, kubectl } = yield* execute(claimedRun({ repo, runId: RUN_ID }), {
        sandbox: null,
      });
      expect(finishes(calls).map((call) => call.outcome.error)).toEqual([
        'runtime "sandbox" is not enabled on this worker: set AUTO_SANDBOX_NAMESPACE to a Kubernetes namespace (GKE Sandbox), or use "process" or "container"',
      ]);
      expect(kubectl).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
