/**
 * The self-hosted platform end to end: the Bun server (`src/platform/bun/main.ts`)
 * and an executor worker (`src/executor/main.ts`) as real processes, a SQLite
 * file, and examples/hello-auto created, triggered and read over HTTP.
 */
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as net from "node:net";
import { fileURLToPath } from "node:url";
import { TEST_SECRET_KEY } from "../src/core/testing.ts";
import { Automation } from "../src/domain/Automation.ts";
import { HookResponse } from "../src/domain/Delivery.ts";
import { RunLogPage } from "../src/domain/Run.ts";
import { apiPaths } from "../src/routes.ts";
import { awaitFinishedRun, get, postJson, requestJson } from "./support.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const ADMIN = "smoke-admin-token";
const EXECUTOR = "smoke-executor-token";
const asAdmin = HttpClientRequest.bearerToken(ADMIN);

const freePort = Effect.callback<number>((resume) => {
  const probe = net.createServer();
  probe.once("error", (error) => resume(Effect.die(error)));
  probe.listen(0, "127.0.0.1", () => {
    const address = probe.address();
    if (typeof address !== "object" || address === null) {
      probe.close(() => resume(Effect.die(new Error(`no TCP port in ${String(address)}`))));
      return;
    }
    probe.close(() => resume(Effect.succeed(address.port)));
  });
  return Effect.sync(() => probe.close());
});

/** This process's environment without the developer's `AUTO_*` settings, then `env`. */
const hermeticEnv = (env: Record<string, string>): Record<string, string | undefined> => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("AUTO_"))),
  ...env,
});

/** Starts `bun <entry>` in the repository, keeping its output for failure messages. */
const startBun = (entry: string, env: Record<string, string>, output: Ref.Ref<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make("bun", [entry], { cwd: REPO_ROOT, env: hermeticEnv(env) }),
    );
    yield* handle.all.pipe(
      Stream.decodeText(),
      Stream.runForEach((text) => Ref.update(output, (all) => all + text)),
      Effect.forkScoped,
    );
    return handle;
  });

const awaitHealthy = (base: string) =>
  requestJson(
    get(`${base}${apiPaths.health()}`),
    Schema.Struct({ status: Schema.Literal("ok") }),
  ).pipe(Effect.retry(Schedule.spaced("200 millis")), Effect.timeout("30 seconds"));

describe("self-hosted server and worker", () => {
  it.live(
    "run examples/hello-auto from a hook and stop cleanly",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-selfhost-" });
        const dbPath = path.join(dir, "data", "auto.db");
        const port = yield* freePort;
        const base = `http://127.0.0.1:${port}`;
        const output = yield* Ref.make("");

        const scenario = Effect.gen(function* () {
          const server = yield* startBun(
            "src/platform/bun/main.ts",
            {
              PORT: String(port),
              AUTO_DB_PATH: dbPath,
              AUTO_ADMIN_TOKEN: ADMIN,
              AUTO_EXECUTOR_TOKEN: EXECUTOR,
              AUTO_SECRET_KEY: TEST_SECRET_KEY,
            },
            output,
          );
          yield* awaitHealthy(base);
          yield* startBun(
            "src/executor/main.ts",
            {
              AUTO_URL: base,
              AUTO_EXECUTOR_TOKEN: EXECUTOR,
              AUTO_WORKER_ID: "smoke-worker",
              AUTO_STATE_ROOT: path.join(dir, "state"),
              AUTO_MIRRORS_DIR: path.join(dir, "mirrors"),
              AUTO_POLL_INTERVAL: "200 millis",
            },
            output,
          );

          const created = yield* requestJson(
            postJson(`${base}${apiPaths.automations()}`, {
              name: "hello",
              repo: "examples/hello-auto",
              autoDir: ".auto",
              env: [{ key: "GREETING", value: "hola" }],
            }).pipe(asAdmin),
            Automation,
          );
          expect(created.status).toBe(201);

          const triggered = yield* requestJson(
            postJson(`${base}${apiPaths.hook(created.body.id)}`, { name: "auto" }),
            HookResponse,
          );
          expect(triggered.status).toBe(202);
          const queued = triggered.body.run;
          if (queued === null) return yield* Effect.die(new Error("an http hook queues a run"));

          const run = yield* awaitFinishedRun(
            get(`${base}${apiPaths.run(queued.id)}`).pipe(asAdmin),
          ).pipe(Effect.timeout("60 seconds"));
          expect(run).toMatchObject({ status: "succeeded", exitCode: 0, workerId: "smoke-worker" });

          const logs = yield* requestJson(
            get(`${base}${apiPaths.runLogs(run.id)}`).pipe(asAdmin),
            RunLogPage,
          );
          expect(logs.body.done).toBe(true);
          const stdout = logs.body.chunks
            .filter((chunk) => chunk.stream === "stdout")
            .map((chunk) => chunk.text)
            .join("");
          expect(stdout).toContain("hola, auto!");
          expect(stdout).toContain(`run=${run.id}`);

          yield* server.kill({ killSignal: "SIGTERM", forceKillAfter: "30 seconds" });
          // 130 is BunRuntime's code for an interrupted main fiber: the server shut itself
          // down on SIGTERM instead of being killed after `forceKillAfter`.
          expect(yield* server.exitCode).toBe(130);
          // A clean close checkpoints the WAL into the database file and removes it.
          expect(yield* fs.exists(`${dbPath}-wal`)).toBe(false);
          expect(yield* fs.exists(dbPath)).toBe(true);
        }).pipe(Effect.scoped);

        yield* scenario.pipe(
          Effect.tapCause(() =>
            Ref.get(output).pipe(Effect.flatMap((text) => Effect.logError(`processes:\n${text}`))),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  );
});
