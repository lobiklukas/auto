/**
 * Executes one claimed run: workspace, `auto.config`, runtime, then the setup
 * and run commands under the config's timeout, with its output and its trace
 * streamed to the server. A heartbeat keeps the lease; a requested cancel or a lost lease
 * stops the workflow (closing its scope kills the process group, or removes
 * the run's containers).
 */
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Redacted,
  Ref,
  Schedule,
  Stream,
} from "effect";
import type { ClaimedRun } from "../domain/Executor.ts";
import type { LeaseLost } from "../domain/Run.ts";
import { runAutoConfig } from "./autoConfig.ts";
import { ExecutorClient, ExecutorClientError, isTransient, type Outcome } from "./client.ts";
import { workflowEnv } from "./env.ts";
import { type LogShipper, makeLogShipper, maskSecrets } from "./logShipper.ts";
import { renewRunDirs } from "./retention.ts";
import { runStateDir, runTraceFile } from "./runDirs.ts";
import { readRunResult } from "./runResult.ts";
import type { RunSession } from "./runtime/contract.ts";
import { Runtimes } from "./runtimes.ts";
import { ExecutorSettings, PORTS_PER_SLOT } from "./settings.ts";
import { makeTraceShipper } from "./traceShipper.ts";
import { Workspaces } from "./workspace.ts";

/** What running the workflow attempts; `executeRun` adds the result read from the state dir. */
type AttemptOutcome = Omit<Outcome, "result">;

const failed = (error: string, exitCode: number | null = null): AttemptOutcome => ({
  status: "failed",
  exitCode,
  error,
});

const systemLine = (shipper: LogShipper, text: string) =>
  shipper.push({ stream: "system", text: `${text}\n` });

const FINISH_RETRIES = 5;

const runCommand = (session: RunSession, command: string, shipper: LogShipper) =>
  Effect.scoped(
    Effect.gen(function* () {
      const running = yield* session.start(command);
      yield* running.output.pipe(Stream.runForEach(shipper.push));
      return yield* running.exitCode;
    }),
  );

/** Everything from checkout to exit code. Never fails: problems become a failed outcome. */
const runWorkflow = Effect.fn("executor.runWorkflow")(
  function* (
    claimed: ClaimedRun,
    dirs: { readonly stateDir: string; readonly traceFile: string },
    portBase: number,
    shipper: LogShipper,
  ) {
    const settings = yield* ExecutorSettings;
    const workspaces = yield* Workspaces;
    const runtimes = yield* Runtimes;
    const { run, automation } = claimed;

    const log = (line: string) => systemLine(shipper, line);

    const workspace = yield* workspaces.prepare({ claimed, log });
    const config = yield* runAutoConfig(claimed, workspace.dir);
    const adapter = yield* runtimes.forConfig(config);
    const env = workflowEnv({
      claimed,
      baseEnv: adapter.baseEnv,
      workdir: workspace.dir,
      autoDir: automation.autoDir,
      runtime: config.runtime,
      ...dirs,
      portBase,
      apiUrl: settings.apiUrl,
    });
    const session = yield* adapter.open({
      run,
      automation,
      workspace,
      stateDir: dirs.stateDir,
      env,
      log,
    });

    const steps = Effect.gen(function* () {
      const setup = config.setup?.trim() ?? "";
      if (setup !== "") {
        yield* systemLine(shipper, `setup: ${setup}`);
        const code = yield* runCommand(session, setup, shipper);
        if (code !== 0) return failed(`setup exited with code ${code}`, code);
      }
      yield* systemLine(shipper, `run: ${config.run}`);
      const code = yield* runCommand(session, config.run, shipper);
      return code === 0
        ? { status: "succeeded" as const, exitCode: 0, error: null }
        : failed(`workflow exited with code ${code}`, code);
    });

    const timed = yield* steps.pipe(Effect.timeoutOption(config.timeout));
    return Option.getOrElse(timed, () =>
      failed(`workflow timed out after ${Duration.format(config.timeout)}`),
    );
  },
  Effect.scoped,
  (effect, _claimed, _dirs, _portBase, shipper) =>
    effect.pipe(
      Effect.catch((error) =>
        systemLine(shipper, error.message).pipe(Effect.as(failed(error.message))),
      ),
    ),
);

/**
 * Runs a claimed run to its end and reports it, unless its lease is lost.
 * `claimSentAt` is when the claim was sent: the server's lease started no
 * earlier, so the worker's view of it starts there too.
 */
export const executeRun = Effect.fn("executor.executeRun")(function* (
  claimed: ClaimedRun,
  slot: number,
  claimSentAt: number,
) {
  const settings = yield* ExecutorSettings;
  const client = yield* ExecutorClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { run } = claimed;

  const secrets = claimed.secrets.map((secret) => Redacted.value(secret.value));
  // A batch the server refuses (4xx other than a lost lease) would be refused
  // again, so it is dropped rather than retried ahead of everything later.
  const dropRefused = <A>(what: string, sent: Effect.Effect<A, LeaseLost | ExecutorClientError>) =>
    sent.pipe(
      Effect.catchIf(
        (error) => error._tag === "ExecutorClientError" && !isTransient(error),
        (error) =>
          Effect.logWarning(`dropped ${what} of ${run.id} the server refused: ${error.message}`),
      ),
    );
  const shipper = yield* makeLogShipper({
    send: (chunks) => dropRefused(`${chunks.length} log chunks`, client.appendLogs(run, chunks)),
    secrets,
    interval: settings.logFlushInterval,
  });
  const stop = yield* Deferred.make<"cancelled" | "lost">();
  // When the lease surely ends unless a beat gets through: `leaseMs` after the
  // claim, or after the last beat the server confirmed, was sent (the server
  // starts or extends the lease on receipt).
  const leaseDeadline = yield* Ref.make(claimSentAt + claimed.leaseMs);
  // A beat never outlasts its interval and beats keep a fixed rate, so one
  // stalled call still leaves another beat before the lease ends.
  const beatEvery = Duration.millis(Math.max(1, Math.floor(claimed.leaseMs / 3)));
  const heartbeat = Effect.gen(function* () {
    const sentAt = yield* Clock.currentTimeMillis;
    const beat = yield* client.heartbeat(run).pipe(
      Effect.timeoutOrElse({
        duration: beatEvery,
        orElse: () =>
          Effect.fail(
            new ExecutorClientError({ message: "no response to the heartbeat", status: null }),
          ),
      }),
    );
    yield* Ref.set(leaseDeadline, sentAt + claimed.leaseMs);
    if (beat.cancelRequested) yield* Deferred.succeed(stop, "cancelled");
  }).pipe(
    Effect.catchTag("LeaseLost", () => Deferred.succeed(stop, "lost")),
    Effect.catchTag("ExecutorClientError", (error) =>
      Effect.logWarning(`heartbeat for ${run.id} failed: ${error.message}`),
    ),
  );
  yield* heartbeat.pipe(Effect.repeat(Schedule.fixed(beatEvery)), Effect.forkScoped);
  // Without a confirmed beat the server gives the run to another attempt once
  // the lease ends, so this process stops then, even while the server is
  // unreachable.
  const leaseWatch = Effect.gen(function* () {
    const left = (yield* Ref.get(leaseDeadline)) - (yield* Clock.currentTimeMillis);
    if (left > 0) yield* Effect.sleep(Duration.millis(left));
    return left <= 0;
  });
  yield* leaseWatch.pipe(
    Effect.repeat({ until: (ended) => ended }),
    Effect.andThen(Deferred.succeed(stop, "lost")),
    Effect.forkScoped,
  );

  const stateDir = runStateDir(path, settings.stateRoot, run.id);
  const traceFile = runTraceFile(path, stateDir, run.attempt);
  const traces = yield* makeTraceShipper({
    file: traceFile,
    send: (spans) => dropRefused(`${spans.length} spans`, client.appendSpans(run, spans)),
    secrets,
    interval: settings.logFlushInterval,
    notice: (text) => systemLine(shipper, text),
  });
  // The retention of the run's dirs counts from when this worker lets go of it.
  yield* Effect.addFinalizer(() => renewRunDirs(run.id));
  if (claimed.resume) {
    yield* systemLine(shipper, `attempt ${run.attempt}: resuming with the state in ${stateDir}`);
  }
  const workflow = fs.makeDirectory(stateDir, { recursive: true }).pipe(
    Effect.andThen(renewRunDirs(run.id)),
    Effect.matchEffect({
      onFailure: (error) =>
        Effect.succeed(failed(`could not create the state dir: ${error.message}`)),
      onSuccess: () =>
        runWorkflow(
          claimed,
          { stateDir, traceFile },
          settings.portRangeStart + slot * PORTS_PER_SLOT,
          shipper,
        ),
    }),
  );

  const result = yield* Effect.raceFirst(workflow, Deferred.await(stop));
  if (result === "lost") {
    yield* Effect.logWarning(`lost the lease of ${run.id}; stopped it without reporting`);
    return;
  }
  if (result === "cancelled") yield* systemLine(shipper, "cancelled on request");
  const runResult = yield* readRunResult(stateDir, secrets);
  if (runResult.notice !== null) yield* systemLine(shipper, runResult.notice);
  const outcome: Outcome =
    result === "cancelled"
      ? { status: "cancelled", exitCode: null, error: null, result: runResult.result }
      : {
          ...result,
          error: result.error === null ? null : maskSecrets(result.error, secrets),
          result: runResult.result,
        };
  // The spans first: a problem with the trace is a line of the log.
  yield* traces.flush;
  yield* shipper.flush;
  yield* client.finish(run, outcome).pipe(
    // A finish lost to a network blip would rerun the whole workflow after the lease expires.
    Effect.retry({
      times: FINISH_RETRIES,
      schedule: Schedule.exponential("200 millis"),
      while: (error) => error._tag === "ExecutorClientError" && isTransient(error),
    }),
    Effect.catch((error) =>
      Effect.logWarning(
        error._tag === "ExecutorClientError"
          ? `could not finish ${run.id}: ${error.message}`
          : `could not finish ${run.id}: lease lost (an earlier unanswered finish may have landed)`,
      ),
    ),
  );
}, Effect.scoped);
