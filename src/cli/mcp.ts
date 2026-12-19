/**
 * The Model Context Protocol server behind `auto mcp`: newline-delimited
 * JSON-RPC 2.0 on stdin and stdout, one compact JSON message per line. stdout
 * is the protocol only; a failure to reach the server at all is reported by
 * the CLI on stderr before any protocol output.
 */
import { Effect, Result, Schema, Stdio, Stream } from "effect";
import { AutoClient } from "../client/AutoClient.ts";
import {
  JsonRpcFault,
  type McpTool,
  type ToolCallResult,
  findTool,
  invalidParams,
  toolListOf,
  tools,
} from "./mcpTools.ts";
import { writeStdout } from "./output.ts";
import { CLI_VERSION } from "./version.ts";

/** Newest first; the first `initialize` asks for is echoed when it is one of these. */
const PROTOCOL_VERSIONS: ReadonlyArray<string> = ["2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST_PROTOCOL_VERSION = "2025-06-18";
const SERVER_INFO = { name: "auto", version: CLI_VERSION } as const;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

const RequestId = Schema.Union([Schema.String, Schema.Number, Schema.Null]);
type RequestId = typeof RequestId.Type;

const JsonRpcRequest = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(RequestId),
  method: Schema.String,
  params: Schema.optional(Schema.Unknown),
});

const InitializeParams = Schema.Struct({
  protocolVersion: Schema.optional(Schema.String),
});

const ToolCallParams = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(Schema.Unknown),
});

const JsonText = Schema.fromJsonString(Schema.Unknown);

type JsonRpcResponse =
  | { readonly jsonrpc: "2.0"; readonly id: RequestId; readonly result: unknown }
  | {
      readonly jsonrpc: "2.0";
      readonly id: RequestId;
      readonly error: { readonly code: number; readonly message: string };
    };

const encode = (response: JsonRpcResponse): string => JSON.stringify(response);

const resultResponse = (id: RequestId, result: unknown): string =>
  encode({ jsonrpc: "2.0", id, result });

const errorResponse = (id: RequestId, code: number, message: string): string =>
  encode({ jsonrpc: "2.0", id, error: { code, message } });

const defectMessage = (defect: unknown): string =>
  defect instanceof Error ? defect.message : String(defect);

/**
 * The version the client asked for when we speak it, else the newest one;
 * clients must accept the server's answer when it differs from their ask.
 */
export const negotiateProtocolVersion = (params: unknown): string => {
  const decoded = Schema.decodeUnknownResult(InitializeParams)(params ?? {});
  if (Result.isFailure(decoded)) return LATEST_PROTOCOL_VERSION;
  const requested = decoded.success.protocolVersion;
  if (requested === undefined) return LATEST_PROTOCOL_VERSION;
  return PROTOCOL_VERSIONS.some((version) => version === requested)
    ? requested
    : LATEST_PROTOCOL_VERSION;
};

const initializeResult = (params: unknown) => ({
  protocolVersion: negotiateProtocolVersion(params),
  capabilities: { tools: {} },
  serverInfo: SERVER_INFO,
});

const callToolRequest = (
  params: unknown,
  available: ReadonlyArray<McpTool>,
): Effect.Effect<ToolCallResult, JsonRpcFault, AutoClient> =>
  Effect.gen(function* () {
    const decoded = Schema.decodeUnknownResult(ToolCallParams)(params ?? {});
    if (Result.isFailure(decoded)) {
      return yield* invalidParams(`invalid params: ${decoded.failure.message}`);
    }
    const { name, arguments: args } = decoded.success;
    const tool = findTool(name, available);
    if (tool === undefined) {
      return yield* invalidParams(`unknown tool: ${name}`);
    }
    return yield* tool.call(args);
  });

const dispatch = (
  method: string,
  params: unknown,
  available: ReadonlyArray<McpTool>,
): Effect.Effect<unknown, JsonRpcFault, AutoClient> => {
  switch (method) {
    case "initialize":
      return Effect.succeed(initializeResult(params));
    case "ping":
      return Effect.succeed({});
    case "tools/list":
      return Effect.succeed({ tools: toolListOf(available) });
    case "tools/call":
      return callToolRequest(params, available);
    default:
      return Effect.fail(
        new JsonRpcFault({ code: METHOD_NOT_FOUND, message: `method not found: ${method}` }),
      );
  }
};

/**
 * One stdin line to the response line it produces, or `undefined` when it is a
 * notification (no `id`, or a `notifications/*` method). Bad JSON is -32700, a
 * bad request -32600, an unknown method -32601, an unknown tool or bad
 * arguments -32602, and a defect in dispatch -32603; the server keeps reading.
 */
export const handleLine = (
  line: string,
  available: ReadonlyArray<McpTool> = tools,
): Effect.Effect<string | undefined, never, AutoClient> => {
  const parsed = Schema.decodeUnknownResult(JsonText)(line);
  if (Result.isFailure(parsed)) {
    return Effect.succeed(
      errorResponse(null, PARSE_ERROR, `parse error: ${parsed.failure.message}`),
    );
  }
  const decoded = Schema.decodeUnknownResult(JsonRpcRequest)(parsed.success);
  if (Result.isFailure(decoded)) {
    return Effect.succeed(
      errorResponse(null, INVALID_REQUEST, `invalid request: ${decoded.failure.message}`),
    );
  }
  const { id, method, params } = decoded.success;
  if (id === undefined || method.startsWith("notifications/")) return Effect.succeed(undefined);
  const requestId = id;
  return dispatch(method, params, available).pipe(
    Effect.match({
      onFailure: (fault) => errorResponse(requestId, fault.code, fault.message),
      onSuccess: (result) => resultResponse(requestId, result),
    }),
    Effect.catchDefect((defect) =>
      Effect.succeed(
        errorResponse(requestId, INTERNAL_ERROR, `internal error: ${defectMessage(defect)}`),
      ),
    ),
  );
};

/** Reads JSON-RPC lines from stdin until EOF and writes each response line to stdout. */
export const serveMcp = Effect.fn("cli.mcp.serve")(function* () {
  const stdio = yield* Stdio.Stdio;
  yield* stdio.stdin.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) =>
      line.trim() === ""
        ? Effect.void
        : handleLine(line).pipe(
            Effect.flatMap((response) =>
              response === undefined ? Effect.void : writeStdout(`${response}\n`),
            ),
          ),
    ),
  );
});
