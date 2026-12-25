/** `auto runs list|get|logs|trace|cancel|retry|wait`. */
import { Duration, Effect, Option, Schedule, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  allRunSpans,
  AutoClient,
  type AutoClientError,
  isTransient,
} from "../../client/AutoClient.ts";
import { RunId } from "../../domain/Ids.ts";
import { isFinished, LogCursor, type Run, RunListLimit, RunStatus } from "../../domain/Run.ts";
import { withAutoClient } from "../connection.ts";
import { runNotSucceeded } from "../failures.ts";
import { listFilterFlags, listQuery } from "../listFilters.ts";
import { emit, fields, jsonOutput, orDash, table, writeLog, writeStdout } from "../output.ts";
import { runTraceText } from "../traceText.ts";

/** How often `wait` and `logs -f` ask again. */
export const POLL_INTERVAL = Duration.millis(500);

const idArgument = Argument.String("run").pipe(
  Argument.withDescription("The run's id (run_…)"),
  Argument.withSchema(RunId),
);

const runText = (run: Run): string =>
  fields([
    ["id", run.id],
    ["automation", run.automationId],
    [
      "status",
      `${run.status}${run.cancelRequested && !isFinished(run.status) ? " (cancel requested)" : ""}`,
    ],
    ["attempt", `${run.attempt}/${run.maxAttempts}`],
    ["delivery", orDash(run.deliveryId)],
    ["worker", orDash(run.workerId)],
    ["exitCode", orDash(run.exitCode)],
    ["error", orDash(run.error)],
    ...(run.result === null ? [] : [["result", JSON.stringify(run.result) ?? "null"] as const]),
    ["queuedAt", run.queuedAt],
    ["startedAt", orDash(run.startedAt)],
    ["finishedAt", orDash(run.finishedAt)],
  ]);

/**
 * A poll survives a few transient failures in a row, so one blip does not end
 * a long `wait` or `logs -f`; the GETs it retries are idempotent.
 */
const retryTransient = <A, R>(poll: Effect.Effect<A, AutoClientError, R>) =>
  poll.pipe(
    Effect.retry({
      times: 5,
      schedule: Schedule.exponential("200 millis").pipe(Schedule.jittered),
      while: isTransient,
    }),
  );

/**
 * A run's log chunks after `after`, page by page. Without `follow` it ends at
 * the last chunk written so far; with it, it polls until the run is finished
 * and every chunk is read.
 */
const runLogChunks = (id: RunId, options: { readonly after: number; readonly follow: boolean }) =>
  Stream.paginate({ after: options.after, caughtUp: false }, ({ after, caughtUp }) =>
    Effect.gen(function* () {
      const client = yield* AutoClient;
      if (caughtUp) yield* Effect.sleep(POLL_INTERVAL);
      const page = yield* client.getRunLogs(id, after).pipe(retryTransient);
      const reached = page.chunks.at(-1)?.seq ?? after;
      const more = options.follow ? !page.done : reached < page.lastSeq;
      return [
        page.chunks,
        more ? Option.some({ after: reached, caughtUp: reached >= page.lastSeq }) : Option.none(),
      ] as const;
    }),
  );

const list = Command.make(
  "list",
  listFilterFlags(RunStatus.literals, RunListLimit),
  Effect.fn("cli.runs.list")(function* (filters) {
    const client = yield* AutoClient;
    const runs = yield* client.listRuns(yield* listQuery(filters));
    yield* emit(runs, (all) =>
      table(
        ["ID", "STATUS", "ATTEMPT", "EXIT", "QUEUED", "AUTOMATION"],
        all.map((run) => [
          run.id,
          run.status,
          `${run.attempt}/${run.maxAttempts}`,
          orDash(run.exitCode),
          run.queuedAt,
          run.automationId,
        ]),
      ),
    );
  }),
).pipe(Command.withDescription("List runs, newest first"), withAutoClient);

const get = Command.make(
  "get",
  { id: idArgument },
  Effect.fn("cli.runs.get")(function* ({ id }) {
    const client = yield* AutoClient;
    yield* emit(yield* client.getRun(id), runText);
  }),
).pipe(Command.withDescription("Show one run"), withAutoClient);

const logs = Command.make(
  "logs",
  {
    id: idArgument,
    follow: Flag.Boolean("follow").pipe(
      Flag.withAlias("f"),
      Flag.withDescription("Keep reading until the run is finished"),
      Flag.withDefault(false),
    ),
    after: Flag.Int("after").pipe(
      Flag.withDescription("Start after this chunk seq"),
      Flag.withSchema(LogCursor),
      Flag.withDefault(0),
    ),
  },
  Effect.fn("cli.runs.logs")(function* ({ id, follow, after }) {
    const json = yield* jsonOutput;
    yield* runLogChunks(id, { after, follow }).pipe(
      Stream.runForEach((chunk) =>
        json ? writeStdout(`${JSON.stringify(chunk)}\n`) : writeLog(chunk),
      ),
    );
  }),
).pipe(
  Command.withDescription(
    "Print a run's logs; with --json, one chunk object per line ({ runId, seq, stream, text, at })",
  ),
  Command.withExamples([
    { command: "auto runs logs run_… -f", description: "Follow until the run is finished" },
  ]),
  withAutoClient,
);

const trace = Command.make(
  "trace",
  { id: idArgument },
  Effect.fn("cli.runs.trace")(function* ({ id }) {
    const client = yield* AutoClient;
    const { spans } = yield* allRunSpans(client, id, 0);
    yield* emit(spans, runTraceText);
  }),
).pipe(
  Command.withDescription(
    "Print the OpenTelemetry spans the run's workflow recorded, as a tree; with --json, an array of spans",
  ),
  withAutoClient,
);

const cancel = Command.make(
  "cancel",
  { id: idArgument },
  Effect.fn("cli.runs.cancel")(function* ({ id }) {
    const client = yield* AutoClient;
    yield* emit(yield* client.cancelRun(id), runText);
  }),
).pipe(
  Command.withDescription("Cancel a queued run, or ask the worker of a running one to stop it"),
  withAutoClient,
);

const retry = Command.make(
  "retry",
  { id: idArgument },
  Effect.fn("cli.runs.retry")(function* ({ id }) {
    const client = yield* AutoClient;
    yield* emit(yield* client.retryRun(id), runText);
  }),
).pipe(
  Command.withDescription("Queue a new run with the same event (dedupe skipped)"),
  withAutoClient,
);

const wait = Command.make(
  "wait",
  { id: idArgument },
  Effect.fn("cli.runs.wait")(function* ({ id }) {
    const client = yield* AutoClient;
    const run = yield* client.getRun(id).pipe(
      retryTransient,
      Effect.repeat({
        schedule: Schedule.spaced(POLL_INTERVAL),
        until: (current) => isFinished(current.status),
      }),
    );
    yield* emit(run, runText);
    if (run.status !== "succeeded") return yield* runNotSucceeded(run);
  }),
).pipe(
  Command.withDescription(
    "Wait until a run is finished and print it; exits 0 succeeded, 1 failed, 5 cancelled or interrupted",
  ),
  withAutoClient,
);

export const runs = Command.make("runs").pipe(
  Command.withDescription("Inspect, follow, cancel and retry runs"),
  Command.withSubcommands([list, get, logs, trace, cancel, retry, wait]),
);
