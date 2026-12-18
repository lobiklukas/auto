/**
 * The CLI as an agent uses it: the `auto` entry point in its own `bun`
 * process, against the portable API served over HTTP (memory stores) and a
 * real executor worker running workflows with the process runtime.
 */
import { NodeHttpServer, NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import {
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Redacted,
  Schema,
  Stream,
} from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { apiRoutes } from "../src/api.ts";
import { ErrorOutput, jsonLinesOf, jsonOf, type CliResult } from "../src/cli/testing.ts";
import { testCore } from "../src/core/testing.ts";
import { Automation } from "../src/domain/Automation.ts";
import { Delivery, HookResponse } from "../src/domain/Delivery.ts";
import { Run, RunLogChunk } from "../src/domain/Run.ts";
import { ExecutorClientLive } from "../src/executor/client.ts";
import { MirrorsLive } from "../src/executor/mirrors.ts";
import { RuntimesLive } from "../src/executor/runtimes.ts";
import { idleDockerCli, testSettings, testWorkerSettings } from "../src/executor/testing.ts";
import { ExecutorSettings } from "../src/executor/settings.ts";
import { runWorker } from "../src/executor/worker.ts";
import { WorkspacesLive } from "../src/executor/workspace.ts";
import { apiAuthLayer } from "../src/http/testing.ts";

const ADMIN_TOKEN = "e2e-admin";
const EXECUTOR_TOKEN = "e2e-executor";
const CLI_MAIN = fileURLToPath(new URL("../src/cli/main.ts", import.meta.url));

const ApplyOutput = Schema.Struct({ action: Schema.String, automation: Automation });

const serverLayer = HttpRouter.serve(apiRoutes, {
  disableLogger: true,
  disableListenLog: true,
}).pipe(
  Layer.provideMerge(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })),
  Layer.provide(
    Layer.mergeAll(testCore(), apiAuthLayer({ admin: ADMIN_TOKEN, executor: EXECUTOR_TOKEN })),
  ),
);

const serverUrl = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer;
  const address = server.address;
  if (address._tag !== "InetAddressV4") return yield* Effect.die(new Error("not an IPv4 server"));
  return `http://127.0.0.1:${address.port}`;
});

/** A worker pulling from `url`, running each workflow as a host process, until the scope closes. */
const startWorker = Effect.fn("test.startWorker")(function* (url: string, root: string) {
  const settings = testSettings(root, { apiUrl: url });
  yield* runWorker.pipe(
    Effect.provide(
      Layer.mergeAll(ExecutorClientLive, WorkspacesLive, RuntimesLive).pipe(
        Layer.provideMerge(Layer.merge(MirrorsLive, idleDockerCli)),
        Layer.provideMerge(
          Layer.merge(
            Layer.succeed(ExecutorSettings, ExecutorSettings.of(settings)),
            testWorkerSettings({
              executorToken: Option.some(Redacted.make(EXECUTOR_TOKEN)),
              pollInterval: Duration.millis(100),
            }),
          ),
        ),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
    Effect.forkScoped,
  );
});

/** The longest one `auto` process may take; a hung one fails the test with its command. */
const CLI_TIMEOUT = Duration.seconds(30);

/** `auto <args>` in a `bun` process of its own in `cwd`, with stdout a pipe (so JSON). */
const cli = (
  cwd: string,
  base: Readonly<Record<string, string>>,
  args: ReadonlyArray<string>,
  options: { readonly stdin?: string; readonly env?: Readonly<Record<string, string>> } = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const handle = yield* spawner.spawn(
        ChildProcess.make("bun", [CLI_MAIN, ...args], {
          cwd,
          env: { ...base, ...options.env },
          extendEnv: false,
          stdin: Stream.make(new TextEncoder().encode(options.stdin ?? "")),
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      const result: CliResult = { exitCode: Number(exitCode), stdout, stderr };
      return result;
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: CLI_TIMEOUT,
      orElse: () =>
        Effect.die(
          new Error(`auto ${args.join(" ")} did not exit within ${Duration.format(CLI_TIMEOUT)}`),
        ),
    }),
    Effect.orDie,
  );

describe("auto CLI end to end", () => {
  it.live(
    "init → validate → run → secrets → apply → trigger → wait → logs, and Sentry deliveries",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-cli-e2e-" });
        const repo = path.join(root, "repo");
        const url = yield* serverUrl;
        yield* startWorker(url, root);
        const env = {
          PATH: process.env["PATH"] ?? "/usr/bin:/bin",
          HOME: root,
          AUTO_URL: url,
          AUTO_TOKEN: ADMIN_TOKEN,
        };
        const auto = (args: ReadonlyArray<string>, options = {}) => cli(root, env, args, options);
        const ok = (result: CliResult) => {
          assert.strictEqual(
            result.exitCode,
            0,
            `stdout: ${result.stdout}\nstderr: ${result.stderr}`,
          );
          return result;
        };

        // Write and try the workflow locally.
        ok(yield* auto(["init", repo]));
        const workflow = path.join(repo, ".auto", "workflow.ts");
        yield* fs.writeFileString(
          workflow,
          `${yield* fs.readFileString(workflow)}console.log(\`token: \${process.env.E2E_TOKEN}\`);\n`,
        );
        ok(yield* auto(["validate", repo]));
        const local = ok(
          yield* auto(["run", repo, "--event", path.join(repo, ".auto", "event.json")]),
        );
        assert.include(local.stderr, 'event: {"name":"auto"}');

        // Register it with a secret; apply twice is one automation.
        const set = ok(yield* auto(["secrets", "set", "E2E_TOKEN"], { stdin: "tok-123\n" }));
        assert.notInclude(set.stdout, "tok-123");
        const spec = JSON.parse(
          yield* fs.readFileString(path.join(repo, ".auto", "automation.json")),
        );
        const specFile = path.join(root, "automation.json");
        yield* fs.writeFileString(specFile, JSON.stringify({ ...spec, secrets: ["E2E_TOKEN"] }));
        const created = jsonOf(
          ApplyOutput,
          ok(yield* auto(["automations", "apply", "-f", specFile])),
        );
        const again = jsonOf(
          ApplyOutput,
          ok(yield* auto(["automations", "apply", "-f", specFile])),
        );
        assert.deepStrictEqual(
          [created.action, again.action, again.automation.id],
          ["created", "unchanged", created.automation.id],
        );

        // Fire it, wait for the worker to run it, read its logs and the delivery.
        const fired = jsonOf(
          HookResponse,
          ok(yield* auto(["trigger", "repo", "--event", path.join(repo, ".auto", "event.json")])),
        );
        if (fired.run === null) return assert.fail("the hook queued no run");
        const runId = fired.run.id;
        const waited = jsonOf(Run, ok(yield* auto(["runs", "wait", runId])));
        assert.deepStrictEqual([waited.status, waited.exitCode], ["succeeded", 0]);
        const logs = jsonLinesOf(RunLogChunk, ok(yield* auto(["runs", "logs", runId])))
          .map((chunk) => chunk.text)
          .join("");
        assert.include(logs, 'event: {"name":"auto"}');
        assert.include(logs, "token: ***");
        assert.notInclude(logs, "tok-123");
        const delivered = jsonOf(
          Schema.Array(Delivery),
          ok(yield* auto(["deliveries", "list", "--automation", "repo"])),
        );
        assert.deepStrictEqual(
          delivered.map((delivery) => [delivery.status, delivery.runId]),
          [["accepted", runId]],
        );

        // A Sentry automation: a signed and a badly signed issue webhook.
        ok(
          yield* auto(["init", repo, "--auto-dir", ".auto/sentry-fix", "--template", "sentry-fix"]),
        );
        ok(yield* auto(["secrets", "set", "SENTRY_CLIENT_SECRET"], { stdin: "sentry-secret" }));
        ok(yield* auto(["secrets", "set", "SENTRY_AUTH_TOKEN"], { stdin: "sntrys_token" }));
        const sentryDir = path.join(repo, ".auto", "sentry-fix");
        ok(yield* auto(["automations", "apply", "-f", path.join(sentryDir, "automation.json")]));
        const webhook = path.join(sentryDir, "sentry-webhook.json");
        const sentryTrigger = (secret: string) =>
          auto(
            ["trigger", "repo-sentry-fix", "--event", webhook, "--secret-env", "SENTRY_SECRET"],
            { env: { SENTRY_SECRET: secret } },
          );
        // The contract: until the Sentry trigger lands, every Sentry hook is 401 and recorded as rejected.
        for (const secret of ["sentry-secret", "not-the-secret"]) {
          const rejected = yield* sentryTrigger(secret);
          assert.deepStrictEqual(
            [rejected.exitCode, jsonOf(ErrorOutput, rejected, "stderr").code],
            [4, "HookRejected"],
          );
        }
        const sentryDeliveries = jsonOf(
          Schema.Array(Delivery),
          ok(yield* auto(["deliveries", "list", "--automation", "repo-sentry-fix"])),
        );
        assert.deepStrictEqual(
          sentryDeliveries.map((delivery) => [delivery.source, delivery.status, delivery.runId]),
          [
            ["sentry", "rejected", null],
            ["sentry", "rejected", null],
          ],
        );
      }).pipe(Effect.provide(Layer.merge(serverLayer, NodeServices.layer))),
    60_000,
  );
});
