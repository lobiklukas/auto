/**
 * Shows traces in auto: starts a self-hosted server and a worker over a
 * temporary directory, runs the scripted agents of `examples/agent-auto` (one with
 * Effect, one without), prints their traces and the pages that show them, and serves
 * until Ctrl-C. `mise run trace:demo` builds the UI first; `PORT` picks the port.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Config, Console, Effect, FileSystem, Path, Schedule, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { delimiter, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runTraceText } from "../src/cli/traceText.ts";
import { allRunSpans, AutoClient } from "../src/client/AutoClient.ts";
import { AutomationInput } from "../src/domain/Automation.ts";
import { isFinished } from "../src/domain/Run.ts";
import { apiPaths } from "../src/routes.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const DEMOS = [
  { name: "agent (Effect)", autoDir: ".auto" },
  { name: "agent (plain Node)", autoDir: ".auto-node" },
].map((demo) =>
  Schema.decodeUnknownSync(AutomationInput)({ ...demo, repo: "examples/agent-auto" }),
);

/** This script's own bun runs the server, the worker and the workflows, whichever is first on the PATH. */
const PATH = `${dirname(process.execPath)}${delimiter}${process.env["PATH"] ?? ""}`;

/** `bun <entry>` for as long as the scope. */
const start = Effect.fn("traceDemo.start")(function* (entry: string, env: Record<string, string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // The developer's own AUTO_* settings do not apply to the demo.
  const inherited = Object.entries(process.env).filter(([key]) => !key.startsWith("AUTO_"));
  yield* spawner.spawn(
    ChildProcess.make(process.execPath, [entry], {
      cwd: ROOT,
      env: { ...Object.fromEntries(inherited), PATH, ...env },
      stdout: "ignore",
      stderr: "inherit",
    }),
  );
});

const demo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-trace-demo-" });
  const port = yield* Config.Port("PORT").pipe(Config.withDefault(8090));
  const url = `http://localhost:${port}`;

  yield* start("src/platform/bun/main.ts", {
    PORT: String(port),
    AUTO_DB_PATH: path.join(dir, "auto.db"),
  });
  yield* HttpClient.get(`${url}${apiPaths.health()}`).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.retry(Schedule.spaced("200 millis")),
    Effect.timeout("20 seconds"),
  );
  yield* start("src/executor/main.ts", {
    AUTO_URL: url,
    AUTO_STATE_ROOT: path.join(dir, "state"),
    AUTO_POLL_INTERVAL: "200 millis",
  });

  yield* Effect.gen(function* () {
    const client = yield* AutoClient;
    for (const input of DEMOS) {
      const automation = yield* client.createAutomation(input);
      const { run } = yield* client.runAutomation(automation.id, { event: {} });
      if (run === null) return yield* Effect.die(new Error("the run was not queued"));
      const finished = yield* client.getRun(run.id).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("300 millis"),
          until: ({ status }) => isFinished(status),
        }),
        Effect.timeout("60 seconds"),
      );
      const { spans } = yield* allRunSpans(client, run.id, 0);
      yield* Console.log(
        `\n${automation.name}: ${finished.status}  ${url}/runs/${run.id}\n${runTraceText(spans)}`,
      );
    }
  }).pipe(Effect.provide(AutoClient.layer({ baseUrl: url })));

  yield* Console.log(`\nServing ${url} until Ctrl-C.`);
  return yield* Effect.never;
});

BunRuntime.runMain(
  demo.pipe(Effect.scoped, Effect.provide([BunServices.layer, FetchHttpClient.layer])),
);
