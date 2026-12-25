import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Config, Effect, Metric, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { runWorkflow, WorkflowContext } from "./effect.ts";
import { RunContextError } from "./run.ts";
import { StepError, stepEffect } from "./steps.ts";

const Triage = Schema.Struct({ app: Schema.String, testFile: Schema.String });

const RUN_ID = "run_0000000000000000000000000a";
const AUTOMATION_ID = "aut_0000000000000000000000000a";
const AUTOMATION_NAME = "sentry fix";

const runEnv = (stateDir: string): Record<string, string> => ({
  AUTO_RUN_ID: RUN_ID,
  AUTO_ATTEMPT: "2",
  AUTO_AUTOMATION_ID: AUTOMATION_ID,
  AUTO_AUTOMATION_NAME: AUTOMATION_NAME,
  AUTO_WORKDIR: "/srv/auto/state/checkouts/run_0000000000000000000000000a",
  AUTO_AUTO_DIR: ".auto",
  AUTO_RUNTIME: "process",
  AUTO_STATE_DIR: stateDir,
  AUTO_PORT_BASE: "20100",
  AUTO_URL: "http://server:8080",
  AUTO_EVENT: JSON.stringify({ name: "auto" }),
});

/** A scratch state dir, removed when `use` settles. */
const withStateDir = async <A>(use: (stateDir: string) => Promise<A>): Promise<A> => {
  const stateDir = await mkdtemp(join(tmpdir(), "auto-effect-"));
  try {
    return await use(stateDir);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
};

const resultFile = (stateDir: string) => join(stateDir, "result.json");
const stepFile = (stateDir: string, name: string) => join(stateDir, "steps", `${name}.json`);

const fileExists = async (file: string): Promise<boolean> => {
  try {
    await readFile(file, "utf8");
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
};

/** Starts an HTTP server on an ephemeral loopback port and returns its base URL. */
const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the server did not bind a port");
  }
  return `http://127.0.0.1:${address.port}`;
};

const closeServer = async (server: Server): Promise<void> => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
};

type CapturedPost = { readonly path: string; readonly body: string };

type Collector = {
  readonly endpoint: string;
  readonly posts: ReadonlyArray<CapturedPost>;
  readonly close: () => Promise<void>;
};

/**
 * A local OTLP/HTTP collector on an ephemeral loopback port that records every
 * POST and answers 200, unless `respond` is false: then it accepts the request
 * and never answers.
 */
const startCollector = async (options: { readonly respond?: boolean } = {}): Promise<Collector> => {
  const respond = options.respond !== false;
  const posts: Array<CapturedPost> = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      posts.push({ path: request.url ?? "", body });
      if (!respond) return;
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  const endpoint = await listen(server);
  return { endpoint, posts, close: () => closeServer(server) };
};

const Attribute = Schema.Struct({
  key: Schema.String,
  value: Schema.Struct({
    stringValue: Schema.optional(Schema.String),
    intValue: Schema.optional(Schema.Union([Schema.Number, Schema.String])),
    boolValue: Schema.optional(Schema.Boolean),
  }),
});
type Attribute = typeof Attribute.Type;

const Span = Schema.Struct({
  name: Schema.String,
  attributes: Schema.optional(Schema.Array(Attribute)),
});
type Span = typeof Span.Type;

const Traces = Schema.Struct({
  resourceSpans: Schema.Array(
    Schema.Struct({
      resource: Schema.Struct({ attributes: Schema.Array(Attribute) }),
      scopeSpans: Schema.Array(Schema.Struct({ spans: Schema.Array(Span) })),
    }),
  ),
});

const Metrics = Schema.Struct({
  resourceMetrics: Schema.Array(
    Schema.Struct({
      resource: Schema.Struct({ attributes: Schema.Array(Attribute) }),
    }),
  ),
});

const attributeOf = (attributes: ReadonlyArray<Attribute>, key: string): Attribute["value"] => {
  const found = attributes.find((attribute) => attribute.key === key);
  if (found === undefined) throw new Error(`no attribute "${key}"`);
  return found.value;
};

const decodeTraces = (posts: ReadonlyArray<CapturedPost>): ReadonlyArray<Span> =>
  posts
    .filter((post) => post.path === "/v1/traces")
    .flatMap((post) => {
      const traces = Schema.decodeUnknownSync(Traces)(JSON.parse(post.body));
      return traces.resourceSpans.flatMap((resourceSpans) =>
        resourceSpans.scopeSpans.flatMap((scopeSpans) => scopeSpans.spans),
      );
    });

const traceResourceAttributesOf = (posts: ReadonlyArray<CapturedPost>): ReadonlyArray<Attribute> =>
  posts
    .filter((post) => post.path === "/v1/traces")
    .flatMap((post) => {
      const traces = Schema.decodeUnknownSync(Traces)(JSON.parse(post.body));
      return traces.resourceSpans.flatMap((resourceSpans) => resourceSpans.resource.attributes);
    });

const metricResourceAttributesOf = (posts: ReadonlyArray<CapturedPost>): ReadonlyArray<Attribute> =>
  posts
    .filter((post) => post.path === "/v1/metrics")
    .flatMap((post) => {
      const metrics = Schema.decodeUnknownSync(Metrics)(JSON.parse(post.body));
      return metrics.resourceMetrics.flatMap(
        (resourceMetrics) => resourceMetrics.resource.attributes,
      );
    });

describe("runWorkflow", () => {
  it("provides the run context as WorkflowContext, writes result.json and returns the value", () =>
    withStateDir(async (stateDir) => {
      let calls = 0;
      const program = Effect.gen(function* () {
        const context = yield* WorkflowContext;
        const triage = yield* stepEffect(
          "triage",
          Triage,
          Effect.sync(() => {
            calls += 1;
            return { app: "api", testFile: "api.test.ts" };
          }),
        );
        return {
          runId: context.runId,
          attempt: context.attempt,
          resumed: context.resumed,
          automationId: context.automationId,
          automationName: context.automationName,
          event: context.event,
          triage,
        };
      });

      const value = await runWorkflow(program, { env: runEnv(stateDir) });

      expect(value).toEqual({
        runId: RUN_ID,
        attempt: 2,
        resumed: true,
        automationId: AUTOMATION_ID,
        automationName: AUTOMATION_NAME,
        event: { name: "auto" },
        triage: { app: "api", testFile: "api.test.ts" },
      });
      expect(calls).toBe(1);
      expect(JSON.parse(await readFile(resultFile(stateDir), "utf8"))).toEqual(value);
      expect(JSON.parse(await readFile(stepFile(stateDir, "triage"), "utf8"))).toEqual({
        app: "api",
        testFile: "api.test.ts",
      });
    }));

  it("rejects with RunContextError when the AUTO_* env is missing or malformed", () =>
    withStateDir(async (stateDir) => {
      const { AUTO_STATE_DIR: _, ...withoutStateDir } = runEnv(stateDir);
      await expect(
        runWorkflow(Effect.succeed("never"), { env: withoutStateDir }),
      ).rejects.toBeInstanceOf(RunContextError);
      await expect(
        runWorkflow(Effect.succeed("never"), {
          env: { ...runEnv(stateDir), AUTO_ATTEMPT: "zero" },
        }),
      ).rejects.toBeInstanceOf(RunContextError);
      expect(await fileExists(resultFile(stateDir))).toBe(false);
    }));

  it("honours options.env for the run context and Config without touching process.env", () =>
    withStateDir(async (stateDir) => {
      const previousRunId = process.env.AUTO_RUN_ID;
      const previousGreeting = process.env.GREETING;
      process.env.AUTO_RUN_ID = "run_from_process_env";
      process.env.GREETING = "process-greeting";
      try {
        const program = Effect.gen(function* () {
          const context = yield* WorkflowContext;
          const greeting = yield* Config.String("GREETING");
          return { runId: context.runId, greeting };
        });
        const value = await runWorkflow(program, {
          env: { ...runEnv(stateDir), GREETING: "env-greeting" },
        });
        expect(value).toEqual({ runId: RUN_ID, greeting: "env-greeting" });
        expect(process.env.AUTO_RUN_ID).toBe("run_from_process_env");
        expect(process.env.GREETING).toBe("process-greeting");
      } finally {
        if (previousRunId === undefined) delete process.env.AUTO_RUN_ID;
        else process.env.AUTO_RUN_ID = previousRunId;
        if (previousGreeting === undefined) delete process.env.GREETING;
        else process.env.GREETING = previousGreeting;
      }
    }));

  it("logs a failing program, rejects with its error and writes no result", () =>
    withStateDir(async (stateDir) => {
      const program = Effect.gen(function* () {
        yield* Effect.fail(new Error("boom in workflow"));
        return "unreachable";
      });

      await expect(runWorkflow(program, { env: runEnv(stateDir) })).rejects.toThrow(
        "boom in workflow",
      );
      expect(await fileExists(resultFile(stateDir))).toBe(false);
    }));

  it("encodes and decodes the result through resultSchema", () =>
    withStateDir(async (stateDir) => {
      const Count = Schema.Struct({ n: Schema.NumberFromString });
      const value = await runWorkflow(Effect.succeed({ n: 42 }), {
        env: runEnv(stateDir),
        resultSchema: Count,
      });

      expect(value).toEqual({ n: 42 });
      expect(typeof value.n).toBe("number");
      expect(JSON.parse(await readFile(resultFile(stateDir), "utf8"))).toEqual({ n: "42" });
    }));

  it("writes no result.json when the program returns undefined", () =>
    withStateDir(async (stateDir) => {
      const value = await runWorkflow(Effect.void, { env: runEnv(stateDir) });

      expect(value).toBeUndefined();
      expect(await fileExists(resultFile(stateDir))).toBe(false);
    }));

  it("rejects a non-JSON result with StepError and writes no result.json", () =>
    withStateDir(async (stateDir) => {
      await expect(
        runWorkflow(Effect.succeed(new Date(0)), { env: runEnv(stateDir) }),
      ).rejects.toBeInstanceOf(StepError);
      expect(await fileExists(resultFile(stateDir))).toBe(false);
    }));

  it("provides an HttpClient over fetch to the program", () =>
    withStateDir(async (stateDir) => {
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ pong: true }));
      });
      const baseUrl = await listen(server);
      try {
        const Pong = Schema.Struct({ pong: Schema.Boolean });
        const program = Effect.gen(function* () {
          const client = yield* HttpClient.HttpClient;
          const response = yield* client.execute(HttpClientRequest.get(`${baseUrl}/ping`));
          return yield* HttpClientResponse.schemaBodyJson(Pong)(response);
        });

        expect(await runWorkflow(program, { env: runEnv(stateDir) })).toEqual({ pong: true });
      } finally {
        await closeServer(server);
      }
    }));
});

describe("runWorkflow telemetry", () => {
  it("exports traces, metrics and logs over OTLP and flushes before it settles", () =>
    withStateDir(async (stateDir) => {
      const collector = await startCollector();
      try {
        const env = {
          ...runEnv(stateDir),
          OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
          OTEL_TRACES_EXPORTER: "otlp",
          OTEL_METRICS_EXPORTER: "otlp",
          OTEL_LOGS_EXPORTER: "otlp",
          OTEL_SERVICE_NAME: "auto-test-service",
        };
        const greetings = Metric.counter("auto_test_greetings_total");
        const program = Effect.gen(function* () {
          const context = yield* WorkflowContext;
          yield* Effect.log("hello collector");
          yield* Metric.update(greetings, 1);
          const inner = yield* Effect.succeed("done").pipe(Effect.withSpan("inner"));
          const first = yield* stepEffect(
            "greet",
            Triage,
            Effect.succeed({ app: "api", testFile: "api.test.ts" }),
          );
          const cached = yield* stepEffect(
            "greet",
            Triage,
            Effect.succeed({ app: "java", testFile: "java.test.ts" }),
          );
          return { runId: context.runId, inner, first, cached };
        });

        const value = await runWorkflow(program, { env });
        expect(value.inner).toBe("done");

        const posts = collector.posts;
        const logPost = posts.find((post) => post.path === "/v1/logs");
        expect(logPost?.body).toContain("hello collector");
        const metricsPost = posts.find((post) => post.path === "/v1/metrics");
        expect(metricsPost?.body).toContain("auto_test_greetings_total");
        expect(posts.some((post) => post.path === "/v1/traces")).toBe(true);

        const spans = decodeTraces(posts);
        const names = spans.map((span) => span.name);
        expect(names).toEqual(
          expect.arrayContaining(["inner", `auto.workflow ${AUTOMATION_NAME}`, "auto.step.greet"]),
        );
        const stepSpans = spans.filter((span) => span.name === "auto.step.greet");
        expect(stepSpans).toHaveLength(2);
        const cachedFlags = stepSpans.flatMap((span) => {
          const attributes = span.attributes ?? [];
          expect(attributeOf(attributes, "auto.step").stringValue).toBe("greet");
          return [attributeOf(attributes, "auto.step.cached").boolValue];
        });
        expect(cachedFlags.sort()).toEqual([false, true]);

        const resourceAttributes = traceResourceAttributesOf(posts);
        expect(attributeOf(resourceAttributes, "auto.run_id").stringValue).toBe(RUN_ID);
        expect(attributeOf(resourceAttributes, "auto.automation_id").stringValue).toBe(
          AUTOMATION_ID,
        );
        expect(attributeOf(resourceAttributes, "auto.automation_name").stringValue).toBe(
          AUTOMATION_NAME,
        );
        expect(String(attributeOf(resourceAttributes, "auto.attempt").intValue)).toBe("2");
        expect(attributeOf(resourceAttributes, "service.name").stringValue).toBe(
          "auto-test-service",
        );
      } finally {
        await collector.close();
      }
    }));

  it("keeps the default service.name when OTEL_SERVICE_NAME is blank, with metrics export on", () =>
    withStateDir(async (stateDir) => {
      const collector = await startCollector();
      try {
        const env = {
          ...runEnv(stateDir),
          OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
          OTEL_METRICS_EXPORTER: "otlp",
          OTEL_SERVICE_NAME: "",
        };

        expect(await runWorkflow(Effect.succeed("done"), { env })).toBe("done");

        expect(collector.posts.some((post) => post.path === "/v1/metrics")).toBe(true);
        expect(
          attributeOf(metricResourceAttributesOf(collector.posts), "service.name").stringValue,
        ).toBe("auto-workflow");
      } finally {
        await collector.close();
      }
    }));

  it("defaults service.name to auto-workflow and lets options.serviceName override OTEL_SERVICE_NAME", () =>
    withStateDir(async (stateDir) => {
      const defaults = await startCollector();
      try {
        const env = {
          ...runEnv(stateDir),
          OTEL_EXPORTER_OTLP_ENDPOINT: defaults.endpoint,
          OTEL_TRACES_EXPORTER: "otlp",
        };
        await runWorkflow(Effect.succeed("done"), { env });
        expect(
          attributeOf(traceResourceAttributesOf(defaults.posts), "service.name").stringValue,
        ).toBe("auto-workflow");
      } finally {
        await defaults.close();
      }

      const overridden = await startCollector();
      try {
        const env = {
          ...runEnv(stateDir),
          OTEL_EXPORTER_OTLP_ENDPOINT: overridden.endpoint,
          OTEL_TRACES_EXPORTER: "otlp",
          OTEL_SERVICE_NAME: "from-env",
        };
        await runWorkflow(Effect.succeed("done"), { env, serviceName: "from-option" });
        expect(
          attributeOf(traceResourceAttributesOf(overridden.posts), "service.name").stringValue,
        ).toBe("from-option");
      } finally {
        await overridden.close();
      }
    }));

  it("flushes the failing workflow's spans before the promise rejects", () =>
    withStateDir(async (stateDir) => {
      const collector = await startCollector();
      try {
        const env = {
          ...runEnv(stateDir),
          OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
          OTEL_TRACES_EXPORTER: "otlp",
        };
        const program = Effect.gen(function* () {
          yield* Effect.succeed("x").pipe(Effect.withSpan("inner"));
          yield* Effect.fail(new Error("boom after span"));
          return "unreachable";
        });

        await expect(runWorkflow(program, { env })).rejects.toThrow("boom after span");
        expect(decodeTraces(collector.posts).map((span) => span.name)).toEqual(
          expect.arrayContaining(["inner"]),
        );
        expect(collector.posts.some((post) => post.path === "/v1/traces")).toBe(true);
      } finally {
        await collector.close();
      }
    }));

  it("sends nothing when only the endpoint is set (no OTEL_*_EXPORTER includes otlp)", () =>
    withStateDir(async (stateDir) => {
      const collector = await startCollector();
      try {
        const env = {
          ...runEnv(stateDir),
          OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
        };
        const program = Effect.gen(function* () {
          yield* Effect.succeed("x").pipe(Effect.withSpan("inner"));
          return "done";
        });

        expect(await runWorkflow(program, { env })).toBe("done");
        expect(collector.posts).toEqual([]);
      } finally {
        await collector.close();
      }
    }));

  it("sends nothing when openTelemetry is disabled", () =>
    withStateDir(async (stateDir) => {
      const collector = await startCollector();
      try {
        const env = {
          ...runEnv(stateDir),
          OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
          OTEL_TRACES_EXPORTER: "otlp",
          OTEL_LOGS_EXPORTER: "otlp",
        };
        const program = Effect.gen(function* () {
          yield* Effect.succeed("x").pipe(Effect.withSpan("inner"));
          return "done";
        });

        expect(await runWorkflow(program, { env, openTelemetry: false })).toBe("done");
        expect(collector.posts).toEqual([]);
      } finally {
        await collector.close();
      }
    }));

  it("falls back to no OTLP export when an OTEL_* tuning variable is malformed", () =>
    withStateDir(async (stateDir) => {
      const collector = await startCollector();
      try {
        const env = {
          ...runEnv(stateDir),
          OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
          OTEL_TRACES_EXPORTER: "otlp",
          OTEL_METRICS_EXPORTER: "otlp",
          OTEL_EXPORTER_OTLP_TIMEOUT: "5s",
        };

        expect(await runWorkflow(Effect.succeed({ ok: true }), { env })).toEqual({ ok: true });
        expect(JSON.parse(await readFile(resultFile(stateDir), "utf8"))).toEqual({ ok: true });
        expect(collector.posts).toEqual([]);
      } finally {
        await collector.close();
      }
    }));

  it(
    "bounds the flush so a collector that never answers cannot hang the run",
    () =>
      withStateDir(async (stateDir) => {
        const collector = await startCollector({ respond: false });
        try {
          const env = {
            ...runEnv(stateDir),
            OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
            OTEL_TRACES_EXPORTER: "otlp",
          };

          expect(await runWorkflow(Effect.succeed({ ok: true }), { env })).toEqual({ ok: true });
          expect(JSON.parse(await readFile(resultFile(stateDir), "utf8"))).toEqual({ ok: true });
          expect(collector.posts.some((post) => post.path === "/v1/traces")).toBe(true);
        } finally {
          await collector.close();
        }
      }),
    15_000,
  );

  it("records every span in the trace file, with no collector configured", () =>
    withStateDir(async (stateDir) => {
      const file = join(stateDir, "traces-2.jsonl");
      const env = { ...runEnv(stateDir), AUTO_TRACE_FILE: file };
      const program = Effect.gen(function* () {
        yield* Effect.log("on the span");
        return yield* Effect.fail(new Error("boom"));
      }).pipe(Effect.withSpan("inner"));

      await expect(runWorkflow(program, { env })).rejects.toThrow("boom");

      const recorded = await readFile(file, "utf8");
      expect(decodeTraces([{ path: "/v1/traces", body: recorded.split("\n")[0] ?? "" }])).toEqual([
        expect.objectContaining({ name: "inner" }),
      ]);
      expect(recorded).toContain("on the span");
      expect(recorded).toContain(`"name":"auto.workflow ${AUTOMATION_NAME}"`);
      expect(recorded.trimEnd().split("\n")).toHaveLength(2);
    }));

  it("records the same span ids for the collector and the trace file", () =>
    withStateDir(async (stateDir) => {
      const collector = await startCollector();
      const file = join(stateDir, "traces-2.jsonl");
      try {
        const env = {
          ...runEnv(stateDir),
          AUTO_TRACE_FILE: file,
          OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
          OTEL_TRACES_EXPORTER: "otlp",
        };
        const program = Effect.void.pipe(
          Effect.withSpan("child", { attributes: { answer: 42 } }),
          Effect.withSpan("parent"),
        );
        await runWorkflow(program, { env });

        const idsIn = (text: string) =>
          [...text.matchAll(/"traceId":"(\w+)","spanId":"(\w+)"(?:,"parentSpanId":"(\w+)")?/g)]
            .map(([, ...ids]) => ids.join(" "))
            .sort();
        const recorded = await readFile(file, "utf8");
        const exported = collector.posts.map((post) => post.body).join("\n");
        expect(idsIn(recorded)).toHaveLength(3);
        expect(idsIn(recorded)).toEqual(idsIn(exported));
        expect(recorded).toContain('"key":"answer"');
        expect(exported).toContain('"key":"answer"');
      } finally {
        await collector.close();
      }
    }));

  it("records the trace when the OTEL_* settings are malformed, and none when telemetry is off", () =>
    withStateDir(async (stateDir) => {
      const file = join(stateDir, "traces-2.jsonl");
      const env = { ...runEnv(stateDir), AUTO_TRACE_FILE: file };

      await runWorkflow(Effect.succeed("done"), { env, openTelemetry: false });
      expect(await fileExists(file)).toBe(false);

      await runWorkflow(Effect.succeed("done"), {
        env: {
          ...env,
          OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9",
          OTEL_TRACES_EXPORTER: "otlp",
          OTEL_EXPORTER_OTLP_TIMEOUT: "5s",
          OTEL_RESOURCE_ATTRIBUTES: "%zz",
        },
      });
      expect(await readFile(file, "utf8")).toContain("auto.workflow");
    }));

  it("runs the workflow when the trace file cannot be written", () =>
    withStateDir(async (stateDir) => {
      const env = { ...runEnv(stateDir), AUTO_TRACE_FILE: join(stateDir, "missing", "t.jsonl") };
      expect(await runWorkflow(Effect.succeed("done"), { env })).toBe("done");
    }));
});
