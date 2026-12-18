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
import { createServer, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { apiRoutes } from "../src/api.ts";
import { ErrorOutput, jsonLinesOf, jsonOf, type CliResult } from "../src/cli/testing.ts";
import { fetchSentryApi } from "../src/core/sentryApi.ts";
import { testCore } from "../src/core/testing.ts";
import { Automation } from "../src/domain/Automation.ts";
import { Delivery, HookResponse } from "../src/domain/Delivery.ts";
import { SentryEvent } from "../src/domain/Trigger.ts";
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

/** A JSON file's object, for a test to change a few fields of and write back. */
const JsonObject = Schema.Record(Schema.String, Schema.Unknown);
const jsonObjectOf = Schema.decodeUnknownSync(Schema.fromJsonString(JsonObject));
const WebhookIssue = Schema.Struct({ data: Schema.Struct({ issue: JsonObject }) });

const serverLayer = HttpRouter.serve(apiRoutes, {
  disableLogger: true,
  disableListenLog: true,
}).pipe(
  Layer.provideMerge(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })),
  Layer.provide(
    Layer.mergeAll(
      testCore({ sentryApi: fetchSentryApi }),
      apiAuthLayer({ admin: ADMIN_TOKEN, executor: EXECUTOR_TOKEN }),
    ),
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

/** The issue of the `sentry-fix` template's webhook (an error), and a second one (a warning). */
const ERROR_ISSUE_ID = "4500000001";
const WARNING_ISSUE_ID = "4500000002";

const sentryIssue = (id: string, level: string) => ({
  id,
  shortId: id === ERROR_ISSUE_ID ? "PAT-CM-1" : "PAT-CM-2",
  title: "TypeError: Cannot read properties of undefined",
  culprit: "handler(src/index.ts)",
  permalink: `https://example.sentry.io/issues/${id}/`,
  level,
  count: "1",
  project: { id: "1", name: "pat-cm", slug: "pat-cm", platform: "node" },
});

const sentryLatestEvent = (level: string) => ({
  release: { version: "0000000" },
  tags: [
    { key: "environment", value: "ci-v2" },
    { key: "level", value: level },
  ],
  entries: [{ type: "exception", data: { values: [{ mechanism: { handled: false } }] } }],
});

const SENTRY_ANSWERS = new Map<string, unknown>([
  [`/api/0/issues/${ERROR_ISSUE_ID}/`, sentryIssue(ERROR_ISSUE_ID, "error")],
  [`/api/0/issues/${ERROR_ISSUE_ID}/events/latest/`, sentryLatestEvent("error")],
  [`/api/0/issues/${WARNING_ISSUE_ID}/`, sentryIssue(WARNING_ISSUE_ID, "warning")],
  [`/api/0/issues/${WARNING_ISSUE_ID}/events/latest/`, sentryLatestEvent("warning")],
]);

const answer = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
};

/** A stand-in for Sentry's API on a free port, closed with the scope; its base URL. */
const stubSentryApi = Effect.acquireRelease(
  Effect.callback<ReturnType<typeof createServer>>((resume) => {
    const server = createServer((request, response) => {
      const body =
        request.headers.authorization === "Bearer sntrys_token"
          ? SENTRY_ANSWERS.get(request.url ?? "")
          : undefined;
      if (body === undefined) {
        answer(response, 404, { detail: "The requested resource does not exist" });
      } else {
        answer(response, 200, body);
      }
    });
    server.listen(0, "127.0.0.1", () => {
      resume(Effect.succeed(server));
    });
  }),
  (server) =>
    Effect.callback<void>((resume) => {
      server.close(() => resume(Effect.void));
    }),
).pipe(
  Effect.flatMap((server) => {
    const address = server.address();
    return typeof address === "object" && address !== null
      ? Effect.succeed(`http://127.0.0.1:${address.port}`)
      : Effect.die(new Error("the stub Sentry API has no port"));
  }),
);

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
        const spec = jsonObjectOf(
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

        // A Sentry automation reading a stand-in for Sentry's API: a signed issue webhook is
        // 202 pending, then accepted (and runs) or ignored by a filter; a bad signature is 401.
        const sentryApi = yield* stubSentryApi;
        ok(
          yield* auto(["init", repo, "--auto-dir", ".auto/sentry-fix", "--template", "sentry-fix"]),
        );
        ok(yield* auto(["secrets", "set", "SENTRY_CLIENT_SECRET"], { stdin: "sentry-secret" }));
        ok(yield* auto(["secrets", "set", "SENTRY_AUTH_TOKEN"], { stdin: "sntrys_token" }));
        const sentryDir = path.join(repo, ".auto", "sentry-fix");
        const sentrySpec = jsonObjectOf(
          yield* fs.readFileString(path.join(sentryDir, "automation.json")),
        );
        const sentrySpecFile = path.join(root, "sentry-automation.json");
        const sentryTriggerSpec = Schema.decodeUnknownSync(JsonObject)(sentrySpec["trigger"]);
        yield* fs.writeFileString(
          sentrySpecFile,
          JSON.stringify({ ...sentrySpec, trigger: { ...sentryTriggerSpec, baseUrl: sentryApi } }),
        );
        ok(yield* auto(["automations", "apply", "-f", sentrySpecFile]));
        const webhook = path.join(sentryDir, "sentry-webhook.json");
        const warningWebhook = path.join(root, "sentry-webhook-warning.json");
        const template = jsonObjectOf(yield* fs.readFileString(webhook));
        const templateIssue = Schema.decodeUnknownSync(WebhookIssue)(template).data.issue;
        yield* fs.writeFileString(
          warningWebhook,
          JSON.stringify({
            ...template,
            data: { issue: { ...templateIssue, id: WARNING_ISSUE_ID } },
          }),
        );
        const sentryTrigger = (event: string, secret: string) =>
          auto(["trigger", "repo-sentry-fix", "--event", event, "--secret-env", "SENTRY_SECRET"], {
            env: { SENTRY_SECRET: secret },
          });
        for (const event of [webhook, warningWebhook]) {
          const pending = jsonOf(HookResponse, ok(yield* sentryTrigger(event, "sentry-secret")));
          assert.deepStrictEqual(
            [pending.delivery.source, pending.delivery.status, pending.run],
            ["sentry", "pending", null],
          );
        }
        const rejected = yield* sentryTrigger(webhook, "not-the-secret");
        assert.deepStrictEqual(
          [rejected.exitCode, jsonOf(ErrorOutput, rejected, "stderr").code],
          [4, "HookRejected"],
        );
        const sentryDeliveries = jsonOf(
          Schema.Array(Delivery),
          ok(yield* auto(["deliveries", "list", "--automation", "repo-sentry-fix"])),
        );
        assert.sameDeepMembers(
          sentryDeliveries.map((delivery) => [
            delivery.status,
            delivery.reason?.replace(/ \(body of \d+ bytes not stored\)$/, "") ?? null,
          ]),
          [
            ["accepted", null],
            ["ignored", "levels: warning is not one of error, fatal"],
            ["rejected", "invalid Sentry-Hook-Signature"],
          ],
        );
        const accepted = sentryDeliveries.find((delivery) => delivery.status === "accepted");
        if (accepted === undefined || accepted.runId === null) {
          return assert.fail("the Sentry delivery queued no run");
        }
        const sentryRun = jsonOf(Run, ok(yield* auto(["runs", "wait", accepted.runId])));
        assert.deepStrictEqual(
          [sentryRun.status, sentryRun.dedupeKey],
          ["succeeded", `sentry:${ERROR_ISSUE_ID}`],
        );
        assert.deepStrictEqual(Schema.decodeUnknownSync(SentryEvent)(sentryRun.event), {
          source: "sentry",
          issueId: ERROR_ISSUE_ID,
          shortId: "PAT-CM-1",
          project: "pat-cm",
          url: `https://example.sentry.io/issues/${ERROR_ISSUE_ID}/`,
          environment: "ci-v2",
          release: "0000000",
          tags: { environment: "ci-v2", level: "error" },
          title: "TypeError: Cannot read properties of undefined",
          culprit: "handler(src/index.ts)",
          level: "error",
        });
        const sentryLogs = jsonLinesOf(
          RunLogChunk,
          ok(yield* auto(["runs", "logs", accepted.runId])),
        )
          .map((chunk) => chunk.text)
          .join("");
        assert.include(sentryLogs, "issue PAT-CM-1: TypeError");

        // An operator reruns the fix for that issue by hand, past the signature and the filters.
        const manual = jsonOf(
          HookResponse,
          ok(
            yield* auto([
              "automations",
              "run",
              "repo-sentry-fix",
              "--event",
              path.join(sentryDir, "event.json"),
              "--dedupe-key",
              `sentry:${ERROR_ISSUE_ID}`,
            ]),
          ),
        );
        if (manual.run === null) return assert.fail("the manual run queued no run");
        assert.deepStrictEqual(
          [manual.delivery.source, manual.delivery.status, manual.run.dedupeKey],
          ["manual", "accepted", `sentry:${ERROR_ISSUE_ID}`],
        );
        const manualRun = jsonOf(Run, ok(yield* auto(["runs", "wait", manual.run.id])));
        assert.strictEqual(manualRun.status, "succeeded");
      }).pipe(Effect.provide(Layer.merge(serverLayer, NodeServices.layer))),
    60_000,
  );
});
