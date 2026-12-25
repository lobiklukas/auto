/**
 * The tools `auto mcp` exposes: each calls one `AutoClient` endpoint (or, for
 * `automations_get` and `automations_run`, looks the automation up by id or
 * name as the CLI commands do). Each tool's argument contract is one annotated
 * Effect Schema: `defineTool` derives the `inputSchema` advertised by
 * `tools/list` from that schema and decodes incoming arguments with the same
 * `{ onExcessProperty: "error" }` option, so the two cannot drift.
 */
import { Effect, type JsonSchema, Schema } from "effect";
import { AutoClient, type AutoClientError, type AutoClientService } from "../client/AutoClient.ts";
import {
  DEFAULT_DELIVERY_LIST_LIMIT,
  DeliveryListLimit,
  DeliveryStatus,
  MAX_DEDUPE_KEY_CHARS,
  MAX_DELIVERY_LIST_LIMIT,
  type ManualRunInput,
} from "../domain/Delivery.ts";
import { AutomationId, DeliveryId, RunId } from "../domain/Ids.ts";
import {
  DEFAULT_NOTIFICATION_LIST_LIMIT,
  MAX_NOTIFICATION_LIST_LIMIT,
  NotificationListLimit,
} from "../domain/Notification.ts";
import {
  DEFAULT_RUN_LIST_LIMIT,
  LogCursor,
  MAX_RUN_LIST_LIMIT,
  RunListLimit,
  RunStatus,
} from "../domain/Run.ts";
import { SpanCursor } from "../domain/Span.ts";
import { type InvalidInput, type NotFound, failureOf } from "./failures.ts";
import { findAutomation } from "./lookup.ts";

/** A JSON-RPC protocol error, answered as an `error` response with the request's id. */
export class JsonRpcFault extends Schema.TaggedError<JsonRpcFault>()("JsonRpcFault", {
  code: Schema.Int,
  message: Schema.String,
}) {}

/** The protocol error for an unknown tool or arguments that do not decode. */
export const invalidParams = (message: string): JsonRpcFault =>
  new JsonRpcFault({ code: -32602, message });

type ToolFailure = AutoClientError | InvalidInput | NotFound;

export type ToolCallResult = {
  readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>;
  readonly isError?: true;
};

const jsonText = (value: unknown): string => JSON.stringify(value) ?? "null";

const toolResult = (value: unknown): ToolCallResult => ({
  content: [{ type: "text", text: jsonText(value) }],
});

const toolError = (error: ToolFailure): ToolCallResult => {
  const failure = failureOf(error);
  return {
    content: [{ type: "text", text: jsonText({ error: failure.error, code: failure.code }) }],
    isError: true,
  };
};

export type McpTool = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchema.JsonSchema;
  readonly call: (args: unknown) => Effect.Effect<ToolCallResult, JsonRpcFault, AutoClient>;
};

const inputSchemaOf = (schema: Schema.Constraint): JsonSchema.JsonSchema =>
  Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" }).schema;

const decodeArguments = <A>(
  schema: Schema.ConstraintDecoder<A>,
  args: unknown,
): Effect.Effect<A, JsonRpcFault> =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(args ?? {}).pipe(
    Effect.mapError((error) => invalidParams(`invalid arguments: ${error.message}`)),
  );

type ToolSpec<A> = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly args: Schema.ConstraintDecoder<A>;
  readonly run: (
    input: A,
    client: AutoClientService,
  ) => Effect.Effect<unknown, ToolFailure, AutoClient>;
};

const defineTool = <A>(spec: ToolSpec<A>): McpTool => ({
  name: spec.name,
  title: spec.title,
  description: spec.description,
  inputSchema: inputSchemaOf(spec.args),
  call: (args) =>
    Effect.gen(function* () {
      const client = yield* AutoClient;
      const input = yield* decodeArguments(spec.args, args);
      return yield* spec.run(input, client).pipe(
        Effect.provideService(AutoClient, client),
        Effect.map(toolResult),
        Effect.catch((error) => Effect.succeed(toolError(error))),
      );
    }),
});

/** A tool that takes no arguments; decoding rejects any key. */
const NoArgs = Schema.Record(Schema.String, Schema.Never);

const automationArg = Schema.String.annotate({
  description: "The automation's id (aut_…) or its name",
});

const runArg = RunId.annotate({ description: "The run's id (run_…)" });

const deliveryArg = DeliveryId.annotate({ description: "The delivery's id (dlv_…)" });

const dedupeKeyArg = Schema.String.pipe(
  Schema.check(Schema.isNonEmpty({ message: "dedupeKey must not be blank" })),
  Schema.check(Schema.isPattern(/\S/, { message: "dedupeKey must not be blank" })),
  Schema.check(
    Schema.isMaxLength(MAX_DEDUPE_KEY_CHARS, {
      message: `dedupeKey must be at most ${MAX_DEDUPE_KEY_CHARS} characters`,
    }),
  ),
).annotate({
  description: "Deduplicate by this key under the automation's dedupe policy (default: never)",
});

const automationsList = defineTool({
  name: "automations_list",
  title: "List automations",
  description:
    "List all automations with their repo, trigger, env, secret bindings and run policy.",
  args: NoArgs,
  run: (_input, client) => client.listAutomations(),
});

const automationsGet = defineTool({
  name: "automations_get",
  title: "Get automation",
  description: "Show one automation by its id (aut_…) or name.",
  args: Schema.Struct({ automation: automationArg }),
  run: (input) => findAutomation(input.automation),
});

const automationsRun = defineTool({
  name: "automations_run",
  title: "Run automation",
  description:
    "Run an automation now with an event, past its trigger's verification and filters " +
    "(recorded as a manual delivery). Returns the delivery and the queued run; the run " +
    "carries `result` once it has finished (read it with runs_get).",
  args: Schema.Struct({
    automation: automationArg,
    event: Schema.optionalKey(Schema.Json).annotate({
      description: "The run's event, any JSON value (default {})",
    }),
    dedupeKey: Schema.optionalKey(dedupeKeyArg),
  }),
  run: (input, client) =>
    Effect.gen(function* () {
      const automation = yield* findAutomation(input.automation);
      const runInput: ManualRunInput = {
        event: input.event === undefined ? {} : input.event,
        ...(input.dedupeKey === undefined ? {} : { dedupeKey: input.dedupeKey.trim() }),
      };
      return yield* client.runAutomation(automation.id, runInput);
    }),
});

const runsList = defineTool({
  name: "runs_list",
  title: "List runs",
  description: "List runs, newest first; optionally filtered by automation id and status.",
  args: Schema.Struct({
    automationId: Schema.optionalKey(AutomationId).annotate({
      description: "Only runs of this automation (its id, aut_…)",
    }),
    status: Schema.optionalKey(RunStatus).annotate({ description: "Only runs with this status" }),
    limit: Schema.optionalKey(RunListLimit).annotate({
      description: `At most this many, newest first (1..${MAX_RUN_LIST_LIMIT}, default ${DEFAULT_RUN_LIST_LIMIT})`,
    }),
  }),
  run: (input, client) =>
    client.listRuns({
      automationId: input.automationId,
      status: input.status,
      limit: input.limit,
    }),
});

const runsGet = defineTool({
  name: "runs_get",
  title: "Get run",
  description:
    "Show one run by its id (run_…), including its structured `result` " +
    "(the workflow's `result.json`, or null when absent or invalid).",
  args: Schema.Struct({ run: runArg }),
  run: (input, client) => client.getRun(input.run),
});

const runsLogs = defineTool({
  name: "runs_logs",
  title: "Get run logs",
  description:
    "Read a run's log chunks after a sequence number (default 0). Each chunk has `seq`, " +
    "`stream` (stdout, stderr or system), `text` and `at`.",
  args: Schema.Struct({
    run: runArg,
    after: Schema.optionalKey(LogCursor).annotate({
      description: "Start after this log chunk sequence number (default 0)",
    }),
  }),
  run: (input, client) => client.getRunLogs(input.run, input.after ?? 0),
});

const runsTrace = defineTool({
  name: "runs_trace",
  title: "Get run trace",
  description:
    "Read the OpenTelemetry spans a run's workflow recorded, after a sequence number (default 0). " +
    "Each span has `spanId`, `parentSpanId`, `name`, `startMs`, `durationMs`, `status`, `attributes` " +
    "(`gen_ai.*` for model and tool calls) and `events`. Read again after the last `seq` while it is " +
    "below `lastSeq`.",
  args: Schema.Struct({
    run: runArg,
    after: Schema.optionalKey(SpanCursor).annotate({
      description: "Start after this span sequence number (default 0)",
    }),
  }),
  run: (input, client) => client.getRunSpans(input.run, input.after ?? 0),
});

const runsCancel = defineTool({
  name: "runs_cancel",
  title: "Cancel run",
  description: "Cancel a queued run, or ask the worker of a running one to stop it.",
  args: Schema.Struct({ run: runArg }),
  run: (input, client) => client.cancelRun(input.run),
});

const runsRetry = defineTool({
  name: "runs_retry",
  title: "Retry run",
  description: "Queue a new run with the same event as this finished run (dedupe skipped).",
  args: Schema.Struct({ run: runArg }),
  run: (input, client) => client.retryRun(input.run),
});

const deliveriesList = defineTool({
  name: "deliveries_list",
  title: "List deliveries",
  description:
    "List hook deliveries, newest first; optionally filtered by automation id and status.",
  args: Schema.Struct({
    automationId: Schema.optionalKey(AutomationId).annotate({
      description: "Only deliveries of this automation (its id, aut_…)",
    }),
    status: Schema.optionalKey(DeliveryStatus).annotate({
      description: "Only deliveries with this status",
    }),
    limit: Schema.optionalKey(DeliveryListLimit).annotate({
      description: `At most this many, newest first (1..${MAX_DELIVERY_LIST_LIMIT}, default ${DEFAULT_DELIVERY_LIST_LIMIT})`,
    }),
  }),
  run: (input, client) =>
    client.listDeliveries({
      automationId: input.automationId,
      status: input.status,
      limit: input.limit,
    }),
});

const deliveriesGet = defineTool({
  name: "deliveries_get",
  title: "Get delivery",
  description:
    "Show one delivery by its id (dlv_…) with its status, reason, headers, body and run.",
  args: Schema.Struct({ delivery: deliveryArg }),
  run: (input, client) => client.getDelivery(input.delivery),
});

const deliveriesReplay = defineTool({
  name: "deliveries_replay",
  title: "Replay delivery",
  description:
    "Evaluate a delivery's stored body again as a new delivery " +
    "(skips the trigger's signature and token check).",
  args: Schema.Struct({ delivery: deliveryArg }),
  run: (input, client) => client.replayDelivery(input.delivery),
});

const notificationsList = defineTool({
  name: "notifications_list",
  title: "List notifications",
  description:
    "List run notification attempts, newest first; optionally filtered by automation id and run id. " +
    "Each attempt has a `status` (`sent` or `failed`) and a `reason`.",
  args: Schema.Struct({
    automationId: Schema.optionalKey(AutomationId).annotate({
      description: "Only notifications of this automation (its id, aut_…)",
    }),
    runId: Schema.optionalKey(RunId).annotate({
      description: "Only notifications about this run (run_…)",
    }),
    limit: Schema.optionalKey(NotificationListLimit).annotate({
      description: `At most this many, newest first (1..${MAX_NOTIFICATION_LIST_LIMIT}, default ${DEFAULT_NOTIFICATION_LIST_LIMIT})`,
    }),
  }),
  run: (input, client) =>
    client.listNotifications({
      automationId: input.automationId,
      runId: input.runId,
      limit: input.limit,
    }),
});

const secretsList = defineTool({
  name: "secrets_list",
  title: "List secrets",
  description: "List secrets' metadata (names, usage, description); values are never returned.",
  args: NoArgs,
  run: (_input, client) => client.listSecrets(),
});

export const tools: ReadonlyArray<McpTool> = [
  automationsList,
  automationsGet,
  automationsRun,
  runsList,
  runsGet,
  runsLogs,
  runsTrace,
  runsCancel,
  runsRetry,
  deliveriesList,
  deliveriesGet,
  deliveriesReplay,
  notificationsList,
  secretsList,
];

/** The tools as `tools/list` advertises them, in order. */
export const toolListOf = (from: ReadonlyArray<McpTool> = tools) =>
  from.map(({ name, title, description, inputSchema }) => ({
    name,
    title,
    description,
    inputSchema,
  }));

export const findTool = (name: string, from: ReadonlyArray<McpTool> = tools): McpTool | undefined =>
  from.find((tool) => tool.name === name);
