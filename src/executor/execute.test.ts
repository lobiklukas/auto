import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Clock, Duration, Effect, FileSystem, Path } from "effect";
import { existsSync } from "node:fs";
import type { ClaimedRun } from "../domain/Executor.ts";
import { executeRun } from "./execute.ts";
import {
  claimedRun,
  executorLayer,
  fakeExecutorClient,
  finishAttempts,
  finishes,
  type CallReply,
  type HeartbeatReply,
  shippedSpans,
  shippedText,
  TEST_API_URL,
  TEST_PORT_RANGE_START,
  testSettings,
  workflowRepo,
} from "./testing.ts";

const tempRoot = Effect.flatMap(FileSystem.FileSystem, (fs) =>
  fs.makeTempDirectoryScoped({ prefix: "auto-executor-" }),
);

/** Runs one claimed run through the real workspace and process runtime; returns the client's calls. */
const execute = (
  claimed: ClaimedRun,
  options: {
    readonly slot?: number;
    readonly root?: string;
    /** When the claim was sent; now by default. */
    readonly claimSentAt?: number;
    readonly heartbeat?: (beat: number) => HeartbeatReply;
    readonly logs?: (call: number) => CallReply;
    readonly finish?: (call: number) => CallReply;
  } = {},
) =>
  Effect.gen(function* () {
    const root = options.root ?? (yield* tempRoot);
    const client = yield* fakeExecutorClient({
      heartbeat: options.heartbeat,
      logs: options.logs,
      finish: options.finish,
    });
    const claimSentAt = options.claimSentAt ?? (yield* Clock.currentTimeMillis);
    yield* executeRun(claimed, options.slot ?? 0, claimSentAt).pipe(
      Effect.provide(executorLayer(testSettings(root), client.layer)),
    );
    return yield* client.calls;
  });

const envLines = (stdout: string): Record<string, string> =>
  Object.fromEntries(
    stdout
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("executeRun", () => {
  it.live("runs the workflow with the env contract and reports success", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({
        run: "env | grep -E '^(AUTO_|GREETING=|API_KEY=|PATH=)' | sort",
      });
      const claimed = claimedRun({
        repo,
        event: { name: "auto" },
        env: [{ key: "GREETING", value: "hola" }],
        secrets: [{ env: "API_KEY", value: "k-123" }],
      });
      const calls = yield* execute(claimed, { slot: 2 });

      const env = envLines(shippedText(calls, "stdout"));
      const path = yield* Path.Path;
      expect(env).toMatchObject({
        AUTO_EVENT: JSON.stringify({ name: "auto" }),
        AUTO_RUN_ID: claimed.run.id,
        AUTO_AUTOMATION_ID: claimed.automation.id,
        AUTO_AUTOMATION_NAME: "test automation",
        AUTO_WORKDIR: repo,
        AUTO_AUTO_DIR: ".auto",
        AUTO_RUNTIME: "process",
        AUTO_ATTEMPT: "1",
        AUTO_PORT_BASE: String(TEST_PORT_RANGE_START + 200),
        AUTO_URL: TEST_API_URL,
        GREETING: "hola",
      });
      expect(path.basename(env["AUTO_STATE_DIR"] ?? "")).toBe(claimed.run.id);
      expect(env["AUTO_TRACE_FILE"]).toBe(path.join(env["AUTO_STATE_DIR"] ?? "", "traces-1.jsonl"));
      expect(env["PATH"]).toBeDefined();
      expect(Object.keys(env).filter((key) => key.startsWith("AUTO_"))).toHaveLength(12);
      // The secret value reaches the process but never the logs.
      expect(env["API_KEY"]).toBe("***");
      expect(finishes(calls).map((call) => call.outcome)).toEqual([
        { status: "succeeded", exitCode: 0, error: null, result: null },
      ]);
      expect(shippedText(calls, "system")).toContain("run: env");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("ships the spans of the trace file, masked, before it finishes the run", () =>
    Effect.gen(function* () {
      const line = JSON.stringify({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "t1",
                    spanId: "s1",
                    name: "call k-123",
                    startTimeUnixNano: "1000000",
                    endTimeUnixNano: "3000000",
                  },
                ],
              },
            ],
          },
        ],
      });
      const repo = yield* workflowRepo({
        run: `echo '${line}' >> "$AUTO_TRACE_FILE"; echo nonsense >> "$AUTO_TRACE_FILE"; exit 3`,
      });
      const calls = yield* execute(
        claimedRun({ repo, secrets: [{ env: "API_KEY", value: "k-123" }] }),
      );

      expect(shippedSpans(calls)).toMatchObject([{ name: "call ***", startMs: 1, durationMs: 2 }]);
      expect(calls.findIndex((call) => call._tag === "Spans")).toBeLessThan(
        calls.findIndex((call) => call._tag === "Finish"),
      );
      expect(shippedText(calls, "system")).toContain("trace incomplete: skipped lines");
      expect(finishes(calls).map((call) => call.outcome.exitCode)).toEqual([3]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("streams output while the workflow runs, stdout and stderr apart", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({ run: "echo first; echo oops >&2; sleep 1; echo second" });
      const calls = yield* execute(claimedRun({ repo }));

      const logCalls = calls.filter((call) => call._tag === "Logs");
      const indexOf = (text: string) =>
        logCalls.findIndex((call) =>
          call.chunks.some((chunk) => chunk.stream === "stdout" && chunk.text.includes(text)),
        );
      expect(indexOf("first")).toBeGreaterThanOrEqual(0);
      expect(indexOf("first")).toBeLessThan(indexOf("second"));
      expect(shippedText(calls, "stdout")).toBe("first\nsecond\n");
      expect(shippedText(calls, "stderr")).toBe("oops\n");
      expect(calls.at(-1)?._tag).toBe("Finish");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("masks every secret value, including each line of a multi-line one", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({
        run: 'echo "token=$TOKEN"; echo "$TOKEN" >&2; echo "$CERT"',
      });
      const calls = yield* execute(
        claimedRun({
          repo,
          secrets: [
            { env: "TOKEN", value: "tok-secret-1" },
            { env: "CERT", value: "line-one\nline-two" },
          ],
        }),
      );
      const all = `${shippedText(calls, "stdout")}${shippedText(calls, "stderr")}`;
      expect(all).not.toContain("tok-secret-1");
      expect(all).not.toContain("line-one");
      expect(all).not.toContain("line-two");
      expect(shippedText(calls, "stdout")).toBe("token=***\n***\n***\n");
      expect(shippedText(calls, "stderr")).toBe("***\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("masks secret values in the error it finishes with", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-missing-" });
      const calls = yield* execute(
        claimedRun({
          repo: `${root}/clone-of-tok-secret-1`,
          secrets: [{ env: "TOKEN", value: "tok-secret-1" }],
        }),
      );
      const [finish] = finishes(calls);
      expect(finish?.outcome.status).toBe("failed");
      expect(finish?.outcome.error).toContain("clone-of-***");
      expect(finish?.outcome.error).not.toContain("tok-secret-1");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("reports a non-zero exit and a failed setup as failed runs", () =>
    Effect.gen(function* () {
      const failing = yield* workflowRepo({ run: "echo bad; exit 4" });
      const failed = yield* execute(claimedRun({ repo: failing }));
      expect(finishes(failed).map((call) => call.outcome)).toEqual([
        { status: "failed", exitCode: 4, error: "workflow exited with code 4", result: null },
      ]);

      const badSetup = yield* workflowRepo({ setup: "exit 3", run: "echo never" });
      const setupFailed = yield* execute(claimedRun({ repo: badSetup }));
      expect(finishes(setupFailed).map((call) => call.outcome)).toEqual([
        { status: "failed", exitCode: 3, error: "setup exited with code 3", result: null },
      ]);
      expect(shippedText(setupFailed, "stdout")).not.toContain("never");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("fails a run whose repo has no auto.config", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const empty = yield* fs.makeTempDirectoryScoped({ prefix: "auto-empty-" });
      const calls = yield* execute(claimedRun({ repo: empty }));
      const [finish] = finishes(calls);
      expect(finish?.outcome.status).toBe("failed");
      expect(finish?.outcome.error).toContain("no auto.config.ts");
      expect(shippedText(calls, "system")).toContain("no auto.config.ts");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("stops the workflow at its timeout", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({ run: "echo $$ > pid; exec sleep 30", timeout: "500ms" });
      const [elapsed, calls] = yield* Effect.timed(execute(claimedRun({ repo })));
      expect(Duration.toMillis(elapsed)).toBeLessThan(10_000);
      expect(finishes(calls).map((call) => call.outcome)).toEqual([
        { status: "failed", exitCode: null, error: "workflow timed out after 500ms", result: null },
      ]);
      const fs = yield* FileSystem.FileSystem;
      const pid = Number((yield* fs.readFileString(`${repo}/pid`)).trim());
      expect(isAlive(pid)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("kills the process and finishes cancelled when a cancel is requested", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({ run: "echo started; echo $$ > pid; exec sleep 30" });
      const [elapsed, calls] = yield* Effect.timed(
        execute(claimedRun({ repo, leaseMs: 300 }), {
          // Once the workflow is surely running, however slow its start.
          heartbeat: () => (existsSync(`${repo}/pid`) ? "cancel" : "ok"),
        }),
      );
      expect(Duration.toMillis(elapsed)).toBeLessThan(10_000);
      expect(finishes(calls).map((call) => call.outcome)).toEqual([
        { status: "cancelled", exitCode: null, error: null, result: null },
      ]);
      expect(shippedText(calls, "stdout")).toBe("started\n");
      expect(shippedText(calls, "system")).toContain("cancelled on request");
      const fs = yield* FileSystem.FileSystem;
      const pid = Number((yield* fs.readFileString(`${repo}/pid`)).trim());
      expect(isAlive(pid)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("gives up on a heartbeat that never answers and keeps beating", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({ run: "exec sleep 30" });
      const [elapsed, calls] = yield* Effect.timed(
        execute(claimedRun({ repo, leaseMs: 300 }), {
          heartbeat: (beat) => (beat === 2 ? "hang" : beat >= 3 ? "cancel" : "ok"),
        }),
      );
      expect(Duration.toMillis(elapsed)).toBeLessThan(10_000);
      expect(finishes(calls).map((call) => call.outcome.status)).toEqual(["cancelled"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("stops without reporting when the lease is lost", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({ run: "exec sleep 30" });
      const calls = yield* execute(claimedRun({ repo, leaseMs: 300 }), {
        heartbeat: (beat) => (beat >= 2 ? "lost" : "ok"),
      });
      expect(finishes(calls)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("stops without reporting when no heartbeat gets through before the lease ends", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({ run: "echo $$ > pid; exec sleep 30" });
      const [elapsed, calls] = yield* Effect.timed(
        execute(claimedRun({ repo, leaseMs: 300 }), {
          heartbeat: (beat) => (beat >= 2 ? "hang" : "ok"),
        }),
      );
      expect(Duration.toMillis(elapsed)).toBeLessThan(10_000);
      expect(finishAttempts(calls)).toEqual([]);
      const fs = yield* FileSystem.FileSystem;
      const pid = Number((yield* fs.readFileString(`${repo}/pid`)).trim());
      expect(isAlive(pid)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("counts the lease from when the claim was sent, not from when the run starts", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({ run: "echo $$ > pid; exec sleep 30" });
      // A slow claim: its answer came 2 s after it was sent, so 2 s of the 4 s lease are gone.
      const claimSentAt = (yield* Clock.currentTimeMillis) - 2_000;
      const [elapsed, calls] = yield* Effect.timed(
        execute(claimedRun({ repo, leaseMs: 4_000 }), {
          claimSentAt,
          heartbeat: () => "hang",
        }),
      );
      expect(Duration.toMillis(elapsed)).toBeGreaterThanOrEqual(1_900);
      expect(Duration.toMillis(elapsed)).toBeLessThan(3_500);
      expect(finishAttempts(calls)).toEqual([]);
      const fs = yield* FileSystem.FileSystem;
      const pid = Number((yield* fs.readFileString(`${repo}/pid`)).trim());
      expect(isAlive(pid)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("retries a finish that fails on the network", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({ run: "echo done" });
      const calls = yield* execute(claimedRun({ repo }), {
        finish: (call) => (call <= 2 ? "network" : "ok"),
      });
      expect(finishAttempts(calls)).toHaveLength(3);
      expect(finishes(calls).map((call) => call.outcome.status)).toEqual(["succeeded"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("does not retry a finish the server rejects or answers with a lost lease", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({ run: "echo done" });
      const rejected = yield* execute(claimedRun({ repo }), { finish: () => "rejected" });
      expect(finishAttempts(rejected)).toHaveLength(1);
      // The first finish may have landed without its answer; the retry then finds the run finished.
      const landed = yield* execute(claimedRun({ repo }), {
        finish: (call) => (call === 1 ? "network" : "lost"),
      });
      expect(finishAttempts(landed)).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("drops a log batch the server rejects, so later output still ships", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({ run: "echo first; sleep 1; echo second" });
      const calls = yield* execute(claimedRun({ repo }), {
        logs: (call) => (call === 1 ? "rejected" : "ok"),
      });
      const [first, ...later] = calls.filter((call) => call._tag === "Logs");
      expect(first?.reply).toBe("rejected");
      const dropped = first?.chunks[0];
      if (dropped === undefined) return expect.unreachable();
      expect(later.every((call) => call.reply === "ok")).toBe(true);
      expect(later.flatMap((call) => call.chunks)).not.toContainEqual(dropped);
      expect(shippedText(calls, "stdout")).toContain("second\n");
      expect(finishes(calls).map((call) => call.outcome.status)).toEqual(["succeeded"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("reports the workflow's result.json in finish, masking secret values", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({
        run: 'printf \'{"ok":true,"token":"%s","items":[1,"two"]}\' "$API_KEY" > "$AUTO_STATE_DIR/result.json"',
      });
      const calls = yield* execute(
        claimedRun({ repo, secrets: [{ env: "API_KEY", value: "k-123" }] }),
      );
      const [finish] = finishes(calls);
      expect(finish?.outcome.result).toEqual({ ok: true, token: "***", items: [1, "two"] });
      expect(shippedText(calls, "stdout") + shippedText(calls, "stderr")).not.toContain("k-123");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("ignores an invalid result.json and says why in a system line", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({
        run: 'echo "{not json" > "$AUTO_STATE_DIR/result.json"',
      });
      const calls = yield* execute(claimedRun({ repo }));
      expect(finishes(calls).map((call) => call.outcome)).toEqual([
        { status: "succeeded", exitCode: 0, error: null, result: null },
      ]);
      expect(shippedText(calls, "system")).toContain("ignored result.json: invalid JSON");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("reports the result of a failed run too", () =>
    Effect.gen(function* () {
      const repo = yield* workflowRepo({
        run: 'printf \'{"reason":"broken"}\' > "$AUTO_STATE_DIR/result.json"; exit 2',
      });
      const calls = yield* execute(claimedRun({ repo }));
      expect(finishes(calls).map((call) => call.outcome)).toEqual([
        {
          status: "failed",
          exitCode: 2,
          error: "workflow exited with code 2",
          result: { reason: "broken" },
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("keeps AUTO_STATE_DIR across attempts of a run, and apart between runs", () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const repo = yield* workflowRepo({
        run: [
          'n=$(cat "$AUTO_STATE_DIR/count" 2>/dev/null || echo 0)',
          "n=$((n + 1))",
          'echo "$n" > "$AUTO_STATE_DIR/count"',
          'echo "count=$n attempt=$AUTO_ATTEMPT"',
        ].join("; "),
      });
      const first = yield* execute(claimedRun({ repo, attempt: 1 }), { root });
      expect(shippedText(first, "stdout")).toBe("count=1 attempt=1\n");

      const resumed = yield* execute(claimedRun({ repo, attempt: 2 }), { root });
      expect(shippedText(resumed, "stdout")).toBe("count=2 attempt=2\n");
      expect(shippedText(resumed, "system")).toContain("attempt 2: resuming");

      const other = yield* execute(claimedRun({ repo, runId: "run_0000000000000000000000000b" }), {
        root,
      });
      expect(shippedText(other, "stdout")).toBe("count=1 attempt=1\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
