import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Clock, Duration, Effect, FileSystem } from "effect";
import type { ClaimedRun } from "../../domain/Executor.ts";
import { type DockerCall, fakeDockerCli, type StreamReply } from "../docker/testing.ts";
import { executeRun } from "../execute.ts";
import {
  claimedRun,
  executorLayer,
  fakeExecutorClient,
  finishes,
  type HeartbeatReply,
  shippedText,
  testSettings,
  workflowRepo,
} from "../testing.ts";

const RUN_ID = "run_0000000000000000000000000a";
const CONTAINER = `auto-${RUN_ID}-1`;

/** Runs one claimed run against a fake docker CLI; returns the client's and docker's calls. */
const execute = (
  claimed: ClaimedRun,
  options: {
    readonly exec?: (command: string) => StreamReply;
    readonly heartbeat?: (beat: number) => HeartbeatReply;
  } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-container-" });
    const client = yield* fakeExecutorClient({ heartbeat: options.heartbeat });
    const docker = yield* fakeDockerCli({
      answer: (args) => {
        if (args.join(" ") === `ps --all --quiet --filter label=auto.run=${RUN_ID}`) {
          return Effect.succeed("c-1\n");
        }
        return args.includes("stat") ? Effect.succeed("991\n") : undefined;
      },
      stream: (args) =>
        args[0] === "exec" && options.exec !== undefined
          ? options.exec(args.at(-1) ?? "")
          : { _tag: "Exit", lines: [], exitCode: 0 },
    });
    yield* executeRun(claimed, 0, yield* Clock.currentTimeMillis).pipe(
      Effect.provide(executorLayer(testSettings(root), client.layer, docker.layer)),
    );
    return { calls: yield* client.calls, docker: yield* docker.calls, root };
  });

const commandLines = (calls: ReadonlyArray<DockerCall>) => calls.map((call) => call.args.join(" "));

/** Whether the run's container was removed after its last command started. */
const removedAfterLastExec = (calls: ReadonlyArray<DockerCall>) => {
  const lines = commandLines(calls);
  const lastExec = lines.findLastIndex((line) => line.startsWith("exec "));
  return lastExec >= 0 && lines.lastIndexOf("rm --force --volumes c-1") > lastExec;
};

const containerRepo = (config: Record<string, unknown> & { readonly run: string }) =>
  workflowRepo({ runtime: "container", image: "oven/bun:1.4.5", ...config });

describe("container runtime", () => {
  it.live("runs setup and run as docker exec steps in one labelled container of the run", () =>
    Effect.gen(function* () {
      const repo = yield* containerRepo({ setup: "bun install", run: "bun run .auto/workflow.ts" });
      const { calls, docker, root } = yield* execute(claimedRun({ repo, runId: RUN_ID }), {
        exec: (command) => ({
          _tag: "Exit",
          lines: [{ stream: "stdout", text: `ran ${command}\n` }],
          exitCode: 0,
        }),
      });

      expect(finishes(calls).map((call) => call.outcome)).toEqual([
        { status: "succeeded", exitCode: 0, error: null, result: null },
      ]);
      expect(shippedText(calls, "stdout")).toBe("ran bun install\nran bun run .auto/workflow.ts\n");
      const lines = commandLines(docker);
      const started = lines.findIndex((line) => line.startsWith("run --detach"));
      const execs = lines.filter((line) => line.startsWith("exec "));
      expect(execs).toEqual([
        `exec --workdir ${repo} ${CONTAINER} sh -c bun install`,
        `exec --workdir ${repo} ${CONTAINER} sh -c bun run .auto/workflow.ts`,
      ]);
      const run = lines[started] ?? "";
      expect(run).toContain(
        `--name ${CONTAINER} --label auto.run=${RUN_ID} --label auto.worker=worker-test`,
      );
      expect(run).toContain(
        "--user 1000:1000 --security-opt no-new-privileges --add-host=host.docker.internal:host-gateway --ulimit core=0",
      );
      expect(run).toContain(`--mount type=bind,source=${repo},target=${repo}`);
      const stateDir = `${root}/state/${RUN_ID}`;
      expect(run).toContain(`--mount type=bind,source=${stateDir},target=${stateDir}`);
      expect(run).toContain(`--workdir ${repo} --entrypoint tail oven/bun:1.4.5 -f /dev/null`);
      // Leftovers of the run are removed before its container starts, and everything after it ends.
      const removals = lines.flatMap((line, index) =>
        line === "rm --force --volumes c-1" ? [index] : [],
      );
      expect(removals).toHaveLength(2);
      expect(removals[0]).toBeLessThan(started);
      expect(removals[1]).toBeGreaterThan(lines.lastIndexOf(execs[1] ?? ""));
      expect(shippedText(calls, "system")).toContain(
        `starting container ${CONTAINER} from oven/bun:1.4.5`,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(
    "passes the env, secrets included, in a 0600 env file outside every mount, never in argv",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const repo = yield* containerRepo({ run: "true" });
        const { docker, root } = yield* execute(
          claimedRun({
            repo,
            runId: RUN_ID,
            env: [{ key: "GREETING", value: "hola" }],
            secrets: [{ env: "API_KEY", value: "k-123" }],
          }),
        );
        const started = docker.find(
          (call) => call.args[0] === "run" && call.args.includes("--detach"),
        );
        const envFile = started?.envFile;
        if (envFile == null) return expect.unreachable();
        expect(envFile.path.startsWith(root)).toBe(false);
        expect(envFile.path).toMatch(/auto-env-[^/]+\/env$/);
        expect(envFile.mode).toBe(0o600);
        const env = envFile.contents.split("\n");
        expect(env).toContain("API_KEY=k-123");
        expect(env).toContain("GREETING=hola");
        expect(env).toContain("HOME=/tmp");
        expect(env).toContain(`AUTO_RUN_ID=${RUN_ID}`);
        expect(env).toContain("AUTO_RUNTIME=container");
        expect(env).toContain(`AUTO_WORKDIR=${repo}`);
        // The worker's own env (PATH) stays out of the container.
        expect(env.some((line) => line.startsWith("PATH="))).toBe(false);
        expect(yield* fs.exists(envFile.path)).toBe(false);
        expect(commandLines(docker).join("\n")).not.toContain("k-123");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("fails clearly on an env value with a line break, before starting anything", () =>
    Effect.gen(function* () {
      const repo = yield* containerRepo({ run: "true" });
      const { calls, docker } = yield* execute(
        claimedRun({
          repo,
          runId: RUN_ID,
          secrets: [{ env: "CERT", value: "line-one\nline-two" }],
        }),
      );
      expect(finishes(calls).map((call) => call.outcome.error)).toEqual([
        "env CERT contains a line break, which the container runtime cannot pass (docker --env-file)",
      ]);
      expect(docker).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("mounts the Docker socket with its group, and owns the cache volumes, when asked", () =>
    Effect.gen(function* () {
      const repo = yield* containerRepo({
        run: "true",
        docker: true,
        cache: ["bun:/cache/bun"],
        resources: { cpus: 1.5, memory: "2g" },
      });
      const { docker } = yield* execute(claimedRun({ repo, runId: RUN_ID }));
      const lines = commandLines(docker);
      const run = lines.find((line) => line.startsWith("run --detach")) ?? "";
      expect(run).toContain("--cpus 1.5 --memory 2g");
      expect(run).toContain(
        "--mount type=volume,source=auto-cache-aut_0000000000000000000000000a-bun,target=/cache/bun",
      );
      expect(run).toContain("target=/var/run/docker.sock --group-add 991");
      expect(lines).toContain(
        `run --rm --label auto.run=${RUN_ID} --label auto.worker=worker-test --mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock --entrypoint stat oven/bun:1.4.5 -c %g /var/run/docker.sock`,
      );
      expect(lines).toContain(`exec --user 0 ${CONTAINER} chown 1000:1000 /cache/bun`);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("removes the container when the run is cancelled, times out or loses its lease", () =>
    Effect.gen(function* () {
      const hang = (): StreamReply => ({ _tag: "Hang" });
      /** A command that hangs, and heartbeats that answer `reply` once it has started. */
      const hangThen = (reply: HeartbeatReply) => {
        let started = false;
        return {
          exec: (): StreamReply => {
            started = true;
            return hang();
          },
          heartbeat: (): HeartbeatReply => (started ? reply : "ok"),
        };
      };
      const cancelledRepo = yield* containerRepo({ run: "sleep 30" });
      const cancelled = yield* execute(
        claimedRun({ repo: cancelledRepo, runId: RUN_ID, leaseMs: 300 }),
        hangThen("cancel"),
      );
      expect(finishes(cancelled.calls).map((call) => call.outcome.status)).toEqual(["cancelled"]);
      expect(removedAfterLastExec(cancelled.docker)).toBe(true);

      const timedRepo = yield* containerRepo({ run: "sleep 30", timeout: "300ms" });
      const [elapsed, timed] = yield* Effect.timed(
        execute(claimedRun({ repo: timedRepo, runId: RUN_ID }), { exec: hang }),
      );
      expect(Duration.toMillis(elapsed)).toBeLessThan(10_000);
      expect(finishes(timed.calls).map((call) => call.outcome.error)).toEqual([
        "workflow timed out after 300ms",
      ]);
      expect(removedAfterLastExec(timed.docker)).toBe(true);

      const lostRepo = yield* containerRepo({ run: "sleep 30" });
      const lost = yield* execute(
        claimedRun({ repo: lostRepo, runId: RUN_ID, leaseMs: 300 }),
        hangThen("lost"),
      );
      expect(finishes(lost.calls)).toEqual([]);
      expect(removedAfterLastExec(lost.docker)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("refuses runtime sandbox with a clear error", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({ runtime: "sandbox", run: "true" });
      const { calls } = yield* execute(claimedRun({ repo, runId: RUN_ID }));
      expect(finishes(calls).map((call) => call.outcome.error)).toEqual([
        'runtime "sandbox" is not supported by this executor; use "process" or "container"',
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
