import { assert, describe, it } from "@effect/vitest";
import { Effect, Result, Schema } from "effect";
import { AutoClient } from "../../client/AutoClient.ts";
import { RunQueue } from "../../core/runQueue.ts";
import { Automation } from "../../domain/Automation.ts";
import { Delivery, HookResponse } from "../../domain/Delivery.ts";
import { Notification } from "../../domain/Notification.ts";
import {
  DEFAULT_RUN_LIST_LIMIT,
  MAX_RUN_LIST_LIMIT,
  Run,
  RunLogPage,
  RunStatus,
} from "../../domain/Run.ts";
import { Secret } from "../../domain/Secret.ts";
import { ExitCode } from "../failures.ts";
import { handleLine, negotiateProtocolVersion } from "../mcp.ts";
import type { McpTool } from "../mcpTools.ts";
import {
  type CliResult,
  cliTestLayer,
  ErrorOutput,
  jsonOf,
  runAuto,
  TEST_SERVER_URL,
  tempDirectory,
} from "../testing.ts";
import { CLI_VERSION } from "../version.ts";

const RpcId = Schema.Union([Schema.String, Schema.Number, Schema.Null]);
const RpcResponse = Schema.Union([
  Schema.Struct({ jsonrpc: Schema.Literal("2.0"), id: RpcId, result: Schema.Unknown }),
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: RpcId,
    error: Schema.Struct({ code: Schema.Int, message: Schema.String }),
  }),
]);
type RpcResponse = typeof RpcResponse.Type;

const InitializeResult = Schema.Struct({
  protocolVersion: Schema.String,
  capabilities: Schema.Struct({ tools: Schema.Unknown }),
  serverInfo: Schema.Struct({ name: Schema.String, version: Schema.String }),
});

const ToolInfo = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  description: Schema.String,
  inputSchema: Schema.Struct({
    type: Schema.Literal("object"),
    properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    required: Schema.optional(Schema.Array(Schema.String)),
    additionalProperties: Schema.Literal(false),
  }),
});

const ToolCallResult = Schema.Struct({
  content: Schema.Array(Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })),
  isError: Schema.optional(Schema.Boolean),
});

const ToolErrorBody = Schema.Struct({ error: Schema.String, code: Schema.String });

const ApplyOutput = Schema.Struct({ action: Schema.String, automation: Automation });

const TOOL_NAMES = [
  "automations_list",
  "automations_get",
  "automations_run",
  "runs_list",
  "runs_get",
  "runs_logs",
  "runs_trace",
  "runs_cancel",
  "runs_retry",
  "deliveries_list",
  "deliveries_get",
  "deliveries_replay",
  "notifications_list",
  "secrets_list",
];

const request = (id: number | string, method: string, params?: unknown): string =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method,
    ...(params === undefined ? {} : { params }),
  });

const notification = (method: string, params?: unknown): string =>
  JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });

const toolCall = (id: number, name: string, args?: unknown): string =>
  request(id, "tools/call", { name, ...(args === undefined ? {} : { arguments: args }) });

const runMcp = (lines: ReadonlyArray<string>) =>
  runAuto(["mcp"], { stdin: `${lines.join("\n")}\n` });

/** Every stdout line as one decoded JSON-RPC message; stdout must be only those lines. */
const decodeResponses = (result: CliResult): ReadonlyArray<RpcResponse> => {
  assert.strictEqual(
    result.exitCode,
    ExitCode.ok,
    `exit ${result.exitCode}; stderr: ${result.stderr}`,
  );
  assert.strictEqual(result.stderr, "");
  const lines = result.stdout.split("\n");
  assert.strictEqual(lines.at(-1), "", "stdout ends with a newline");
  const bodies = lines.slice(0, -1);
  return bodies.map((line) => {
    assert.notStrictEqual(line.trim(), "", "no blank stdout line");
    return jsonOf(RpcResponse, { ...result, stdout: line });
  });
};

const decodeLine = (line: string): RpcResponse =>
  jsonOf(RpcResponse, { exitCode: 0, stdout: line, stderr: "" });

const responseAt = (responses: ReadonlyArray<RpcResponse>, index: number): RpcResponse => {
  const response = responses[index];
  if (response === undefined) throw new Error(`no response at index ${index}`);
  return response;
};

const okResult = (response: RpcResponse): unknown => {
  if ("error" in response) {
    throw new Error(
      `expected a result, got error ${response.error.code}: ${response.error.message}`,
    );
  }
  return response.result;
};

const errorOf = (response: RpcResponse): { readonly code: number; readonly message: string } => {
  if (!("error" in response)) throw new Error("expected a JSON-RPC error");
  return response.error;
};

const decodeText = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  text: string,
): S["Type"] => {
  const decoded = Schema.decodeUnknownResult(Schema.fromJsonString(schema))(text);
  if (Result.isFailure(decoded)) {
    throw new Error(`text did not decode: ${decoded.failure.message}\n${text}`);
  }
  return decoded.success;
};

/** The single text content of a tool call result, asserting whether it is an error. */
const toolText = (response: RpcResponse, isError: boolean): string => {
  const decoded = Schema.decodeUnknownResult(ToolCallResult)(okResult(response));
  if (Result.isFailure(decoded)) {
    throw new Error(`tool result did not decode: ${decoded.failure.message}`);
  }
  const { content, isError: failed } = decoded.success;
  const [first, ...rest] = content;
  if (first === undefined || rest.length > 0) {
    throw new Error(`expected one content item, got ${JSON.stringify(decoded.success)}`);
  }
  assert.strictEqual(failed ?? false, isError, `unexpected isError; text: ${first.text}`);
  assert.strictEqual(first.type, "text");
  return first.text;
};

const toolValue = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  response: RpcResponse,
): S["Type"] => decodeText(schema, toolText(response, false));

const toolError = (response: RpcResponse) => decodeText(ToolErrorBody, toolText(response, true));

const seedAutomation = (spec: unknown = { name: "hello", repo: "examples/hello-auto" }) =>
  Effect.gen(function* () {
    const applied = yield* runAuto(["automations", "apply", "-f", "-"], {
      stdin: JSON.stringify(spec),
    });
    return jsonOf(ApplyOutput, applied).automation;
  });

describe("auto mcp", () => {
  it("negotiates the protocol version: echoes a supported ask, else the latest", () => {
    assert.strictEqual(negotiateProtocolVersion({ protocolVersion: "2025-03-26" }), "2025-03-26");
    assert.strictEqual(negotiateProtocolVersion({ protocolVersion: "2024-11-05" }), "2024-11-05");
    assert.strictEqual(negotiateProtocolVersion({ protocolVersion: "1999-01-01" }), "2025-06-18");
    assert.strictEqual(negotiateProtocolVersion({}), "2025-06-18");
    assert.strictEqual(negotiateProtocolVersion(undefined), "2025-06-18");
  });

  it.effect(
    "answers initialize, ping and tools/list; notifications produce no output; every stdout line is JSON",
    () =>
      Effect.gen(function* () {
        const result = yield* runMcp([
          notification("notifications/initialized"),
          request(1, "initialize", {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          }),
          request(2, "initialize", { protocolVersion: "1999-01-01" }),
          request(3, "ping"),
          request(4, "tools/list"),
          request("req-1", "ping"),
          notification("notifications/cancelled", { requestId: 4 }),
        ]);
        const responses = decodeResponses(result);
        assert.deepStrictEqual(
          responses.map((response) => response.id),
          [1, 2, 3, 4, "req-1"],
        );

        const first = decodeText(
          InitializeResult,
          JSON.stringify(okResult(responseAt(responses, 0))),
        );
        assert.strictEqual(first.protocolVersion, "2025-03-26");
        assert.deepStrictEqual(first.capabilities, { tools: {} });
        assert.deepStrictEqual(first.serverInfo, { name: "auto", version: CLI_VERSION });

        const second = decodeText(
          InitializeResult,
          JSON.stringify(okResult(responseAt(responses, 1))),
        );
        assert.strictEqual(second.protocolVersion, "2025-06-18");

        assert.deepStrictEqual(okResult(responseAt(responses, 2)), {});
        assert.deepStrictEqual(okResult(responseAt(responses, 4)), {});

        const tools = decodeText(
          Schema.Struct({ tools: Schema.Array(ToolInfo) }),
          JSON.stringify(okResult(responseAt(responses, 3))),
        ).tools;
        assert.deepStrictEqual(
          tools.map((tool) => tool.name),
          TOOL_NAMES,
        );
        for (const tool of tools) {
          assert.isAbove(tool.title.length, 0, `${tool.name} has a title`);
          assert.isAbove(tool.description.length, 0, `${tool.name} has a description`);
          assert.strictEqual(tool.inputSchema.type, "object");
          for (const required of tool.inputSchema.required ?? []) {
            assert.property(
              tool.inputSchema.properties ?? {},
              required,
              `${tool.name}: ${required}`,
            );
          }
        }
      }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("tools/list advertises schemas derived from each tool's argument schema", () =>
    Effect.gen(function* () {
      const responses = decodeResponses(yield* runMcp([request(1, "tools/list")]));
      const tools = decodeText(
        Schema.Struct({ tools: Schema.Array(ToolInfo) }),
        JSON.stringify(okResult(responseAt(responses, 0))),
      ).tools;
      const inputSchemaOf = (name: string) => {
        const tool = tools.find((candidate) => candidate.name === name);
        if (tool === undefined) throw new Error(`no tool ${name}`);
        return tool.inputSchema;
      };
      assert.deepStrictEqual(inputSchemaOf("automations_list"), {
        type: "object",
        additionalProperties: false,
      });
      assert.deepStrictEqual(inputSchemaOf("runs_get"), {
        type: "object",
        properties: { run: { type: "string", description: "The run's id (run_…)" } },
        required: ["run"],
        additionalProperties: false,
      });
      assert.deepStrictEqual(inputSchemaOf("runs_list"), {
        type: "object",
        properties: {
          automationId: {
            type: "string",
            description: "Only runs of this automation (its id, aut_…)",
          },
          status: {
            type: "string",
            enum: [...RunStatus.literals],
            description: "Only runs with this status",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: MAX_RUN_LIST_LIMIT,
            description: `At most this many, newest first (1..${MAX_RUN_LIST_LIMIT}, default ${DEFAULT_RUN_LIST_LIMIT})`,
          },
        },
        additionalProperties: false,
      });
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("a notification alone produces no stdout and exits 0 at EOF", () =>
    Effect.gen(function* () {
      const notified = yield* runMcp([notification("notifications/initialized")]);
      assert.deepStrictEqual([notified.exitCode, notified.stdout, notified.stderr], [0, "", ""]);
      const empty = yield* runAuto(["mcp"], { stdin: "" });
      assert.deepStrictEqual([empty.exitCode, empty.stdout, empty.stderr], [0, "", ""]);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("a last line without a trailing newline is answered, then EOF exits 0", () =>
    Effect.gen(function* () {
      const result = yield* runAuto(["mcp"], { stdin: request(1, "ping") });
      const responses = decodeResponses(result);
      assert.deepStrictEqual(okResult(responseAt(responses, 0)), {});
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect(
    "automations_list and automations_get (by name or id) return the seeded automation",
    () =>
      Effect.gen(function* () {
        const automation = yield* seedAutomation();
        const responses = decodeResponses(
          yield* runMcp([
            toolCall(1, "automations_list"),
            toolCall(2, "automations_list", {}),
            toolCall(3, "automations_get", { automation: "hello" }),
            toolCall(4, "automations_get", { automation: automation.id }),
          ]),
        );
        assert.deepStrictEqual(toolValue(Schema.Array(Automation), responseAt(responses, 0)), [
          automation,
        ]);
        assert.deepStrictEqual(toolValue(Schema.Array(Automation), responseAt(responses, 1)), [
          automation,
        ]);
        assert.deepStrictEqual(toolValue(Automation, responseAt(responses, 2)), automation);
        assert.deepStrictEqual(toolValue(Automation, responseAt(responses, 3)), automation);
        const listText = toolText(responseAt(responses, 0), false);
        assert.strictEqual(listText, JSON.stringify([automation]));
        assert.notInclude(listText, "\n");
      }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect(
    "automations_run queues a manual run; runs_list, runs_get, runs_logs, runs_cancel and runs_retry work",
    () =>
      Effect.gen(function* () {
        const automation = yield* seedAutomation();
        const ran = decodeResponses(
          yield* runMcp([
            toolCall(1, "automations_run", {
              automation: "hello",
              event: { hello: "world" },
              dedupeKey: "test:1",
            }),
          ]),
        );
        const hook = toolValue(HookResponse, responseAt(ran, 0));
        assert.strictEqual(hook.delivery.source, "manual");
        assert.strictEqual(hook.delivery.status, "accepted");
        const run = hook.run;
        if (run === null) throw new Error("expected a queued run");
        assert.strictEqual(run.status, "queued");
        assert.strictEqual(run.result, null);
        assert.deepStrictEqual(run.event, { hello: "world" });
        assert.strictEqual(run.dedupeKey, "test:1");

        const responses = decodeResponses(
          yield* runMcp([
            toolCall(1, "runs_list", { automationId: automation.id, status: "queued", limit: 10 }),
            toolCall(2, "runs_get", { run: run.id }),
            toolCall(3, "runs_logs", { run: run.id }),
            toolCall(4, "runs_cancel", { run: run.id }),
            toolCall(5, "runs_retry", { run: run.id }),
          ]),
        );
        const listed = toolValue(Schema.Array(Run), responseAt(responses, 0));
        assert.deepStrictEqual(
          listed.map((found) => found.id),
          [run.id],
        );
        const fetched = toolValue(Run, responseAt(responses, 1));
        assert.strictEqual(fetched.id, run.id);
        assert.strictEqual(fetched.result, null);
        assert.deepStrictEqual(toolValue(RunLogPage, responseAt(responses, 2)), {
          chunks: [],
          lastSeq: 0,
          done: false,
        });
        const cancelled = toolValue(Run, responseAt(responses, 3));
        assert.deepStrictEqual([cancelled.id, cancelled.status], [run.id, "cancelled"]);
        const retried = toolValue(Run, responseAt(responses, 4));
        assert.notStrictEqual(retried.id, run.id);
        assert.strictEqual(retried.status, "queued");
        assert.deepStrictEqual(retried.event, { hello: "world" });

        const defaulted = toolValue(
          HookResponse,
          responseAt(
            decodeResponses(
              yield* runMcp([toolCall(1, "automations_run", { automation: automation.id })]),
            ),
            0,
          ),
        );
        if (defaulted.run === null) throw new Error("expected a queued run");
        assert.deepStrictEqual(defaulted.run.event, {});
        assert.strictEqual(defaulted.run.dedupeKey, null);
      }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("deliveries_list/get/replay and secrets_list work without exposing secret values", () =>
    Effect.gen(function* () {
      yield* runAuto(["secrets", "set", "GH_TOKEN"], { stdin: "ghp_example\n" });
      const automation = yield* seedAutomation({
        name: "hello",
        repo: "examples/hello-auto",
        secrets: ["GH_TOKEN"],
      });
      const ran = decodeResponses(
        yield* runMcp([toolCall(1, "automations_run", { automation: "hello", event: { a: 1 } })]),
      );
      const hook = toolValue(HookResponse, responseAt(ran, 0));
      const deliveryId = hook.delivery.id;

      const responses = decodeResponses(
        yield* runMcp([
          toolCall(1, "deliveries_list", {
            automationId: automation.id,
            status: "accepted",
            limit: 5,
          }),
          toolCall(2, "deliveries_get", { delivery: deliveryId }),
          toolCall(3, "deliveries_replay", { delivery: deliveryId }),
          toolCall(4, "secrets_list"),
        ]),
      );
      const listed = toolValue(Schema.Array(Delivery), responseAt(responses, 0));
      assert.deepStrictEqual(
        listed.map((delivery) => delivery.id),
        [deliveryId],
      );
      const got = toolValue(Delivery, responseAt(responses, 1));
      assert.deepStrictEqual(
        [got.id, got.source, got.status, got.body],
        [deliveryId, "manual", "accepted", { a: 1 }],
      );
      const replayed = toolValue(Delivery, responseAt(responses, 2));
      assert.notStrictEqual(replayed.id, deliveryId);
      assert.strictEqual(replayed.source, "manual");
      assert.strictEqual(replayed.status, "accepted");
      assert.notStrictEqual(replayed.runId, null);
      const secrets = toolValue(Schema.Array(Secret), responseAt(responses, 3));
      assert.deepStrictEqual(
        secrets.map((secret) => secret.name),
        ["GH_TOKEN"],
      );
      const secretsText = toolText(responseAt(responses, 3), false);
      assert.notInclude(secretsText, "ghp_example");
      assert.notInclude(secretsText, '"value"');
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("notifications_list lists a failed run's attempts, filtered and bounded", () =>
    Effect.gen(function* () {
      yield* runAuto(["secrets", "set", "SLACK_WEBHOOK"], {
        stdin: "https://hooks.slack.example/services/T/B/X\n",
      });
      const automation = yield* seedAutomation({
        name: "notify",
        repo: "examples/hello-auto",
        notify: { secret: "SLACK_WEBHOOK", on: ["failed"] },
      });
      const ran = decodeResponses(
        yield* runMcp([toolCall(1, "automations_run", { automation: "notify", event: {} })]),
      );
      const hook = toolValue(HookResponse, responseAt(ran, 0));
      const run = hook.run;
      if (run === null) return assert.fail("no run");
      const queue = yield* RunQueue;
      const [claimed] = yield* queue.claim({ workerId: "mcp-test", slots: 1 });
      if (claimed === undefined) return assert.fail("nothing to claim");
      yield* queue.finish(claimed.run.id, {
        workerId: "mcp-test",
        attempt: claimed.run.attempt,
        status: "failed",
        exitCode: 1,
        error: "boom",
        result: { ok: false },
      });

      const responses = decodeResponses(
        yield* runMcp([
          toolCall(1, "notifications_list", {
            automationId: automation.id,
            runId: run.id,
            limit: 5,
          }),
          toolCall(2, "notifications_list", { limit: 0 }),
        ]),
      );
      const listed = toolValue(Schema.Array(Notification), responseAt(responses, 0));
      assert.deepStrictEqual(
        listed.map((each) => [each.automationId, each.runId, each.secret, each.status]),
        [[automation.id, run.id, "SLACK_WEBHOOK", "failed"]],
      );
      assert.strictEqual(errorOf(responseAt(responses, 1)).code, -32602);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("all-optional tools accept omitted or null arguments, and bounds are rejected", () =>
    Effect.gen(function* () {
      const responses = decodeResponses(
        yield* runMcp([
          toolCall(1, "secrets_list", null),
          toolCall(2, "runs_list", null),
          toolCall(3, "runs_list", { limit: 0 }),
          toolCall(4, "runs_logs", { run: "run_00000000000000000000000000", after: -1 }),
          toolCall(5, "notifications_list", null),
        ]),
      );
      assert.deepStrictEqual(toolValue(Schema.Array(Secret), responseAt(responses, 0)), []);
      assert.deepStrictEqual(toolValue(Schema.Array(Run), responseAt(responses, 1)), []);
      assert.strictEqual(errorOf(responseAt(responses, 2)).code, -32602);
      assert.strictEqual(errorOf(responseAt(responses, 3)).code, -32602);
      assert.deepStrictEqual(toolValue(Schema.Array(Notification), responseAt(responses, 4)), []);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect(
    "unknown tools, bad arguments and excess properties are -32602 protocol errors; API failures are isError results",
    () =>
      Effect.gen(function* () {
        const responses = decodeResponses(
          yield* runMcp([
            toolCall(1, "automations_get", {}),
            toolCall(2, "does_not_exist"),
            toolCall(3, "runs_get", { run: "not-a-run-id" }),
            toolCall(4, "automations_get", { automation: "hello", extra: 1 }),
            toolCall(5, "runs_get", { run: "run_00000000000000000000000000" }),
            toolCall(6, "automations_get", { automation: "missing" }),
            request(7, "ping"),
          ]),
        );
        for (const index of [0, 1, 2, 3]) {
          const error = errorOf(responseAt(responses, index));
          assert.strictEqual(error.code, -32602, error.message);
          assert.strictEqual(responseAt(responses, index).id, index + 1);
        }
        assert.strictEqual(toolError(responseAt(responses, 4)).code, "RunNotFound");
        assert.strictEqual(toolError(responseAt(responses, 5)).code, "NotFound");
        assert.deepStrictEqual(okResult(responseAt(responses, 6)), {});
      }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("a defect in dispatch answers -32603 and the server keeps serving", () =>
    Effect.gen(function* () {
      const dying: McpTool = {
        name: "die",
        title: "Die",
        description: "Always defects",
        inputSchema: { type: "object", additionalProperties: false },
        call: () => Effect.die(new Error("boom")),
      };
      const response = yield* handleLine(request(1, "tools/call", { name: "die" }), [dying]);
      if (response === undefined) throw new Error("expected a response");
      const decoded = decodeLine(response);
      assert.strictEqual(decoded.id, 1);
      const error = errorOf(decoded);
      assert.strictEqual(error.code, -32603);
      assert.include(error.message, "boom");
    }).pipe(Effect.provide(AutoClient.layer({ baseUrl: TEST_SERVER_URL }))),
  );

  it.effect(
    "malformed JSON answers -32700, a bad request -32600 and an unknown method -32601, and the next line is served",
    () =>
      Effect.gen(function* () {
        const responses = decodeResponses(
          yield* runMcp([
            "{not json",
            request(1, "ping"),
            request(2, "runs/bogus"),
            JSON.stringify({ jsonrpc: "2.0", id: 3 }),
            JSON.stringify({ jsonrpc: "2.0", id: {}, method: "ping" }),
            request(4, "ping"),
          ]),
        );
        assert.deepStrictEqual(
          responses.map((response) => response.id),
          [null, 1, 2, null, null, 4],
        );
        assert.strictEqual(errorOf(responseAt(responses, 0)).code, -32700);
        assert.deepStrictEqual(okResult(responseAt(responses, 1)), {});
        assert.strictEqual(errorOf(responseAt(responses, 2)).code, -32601);
        assert.strictEqual(errorOf(responseAt(responses, 3)).code, -32600);
        assert.strictEqual(errorOf(responseAt(responses, 4)).code, -32600);
        assert.deepStrictEqual(okResult(responseAt(responses, 5)), {});
      }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("a missing login exits 4 with the error on stderr before any protocol output", () =>
    Effect.gen(function* () {
      const home = yield* tempDirectory("auto-home-");
      const result = yield* runAuto(["mcp"], {
        env: { AUTO_URL: "", HOME: home },
        stdin: `${request(1, "initialize", { protocolVersion: "2025-06-18" })}\n`,
      });
      assert.deepStrictEqual([result.exitCode, result.stdout], [ExitCode.unauthorized, ""]);
      assert.strictEqual(jsonOf(ErrorOutput, result, "stderr").code, "NotLoggedIn");
    }).pipe(Effect.provide(cliTestLayer())),
  );
});
