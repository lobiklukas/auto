/**
 * Executes one claimed run: workspace, `auto.config`, runtime, then the setup
 * and run commands under the config's timeout, with its output streamed to the
 * server. A heartbeat keeps the lease; a requested cancel or a lost lease
 * stops the process (closing its scope kills the process group).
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
import { loadAutoConfig } from "./autoConfig.ts";
import { ExecutorClient, ExecutorClientError, isTransient, type Outcome } from "./client.ts";
import { workflowEnv } from "./env.ts";
import { type LogShipper, makeLogShipper, maskSecrets } from "./logShipper.ts";
import { type ProcessSpec, type RuntimeAdapter, Runtimes } from "./runtime.ts";
import { ExecutorSettings, PORTS_PER_SLOT } from "./settings.ts";
import { Workspaces } from "./workspace.ts";

const failed = (error: string, exitCode: number | null = null): Outcome => ({
  status: "failed",
  exitCode,
  error,
});

const systemLine = (shipper: LogShipper, text: string) =>
  shipper.push({ stream: "system", text: `${text}\n` });

const FINISH_RETRIES = 5;

const runCommand = (adapter: RuntimeAdapter, spec: ProcessSpec, shipper: LogShipper) =>
  Effect.scoped(
    Effect.gen(function* () {
      const running = yield* adapter.start(spec);
      yield* running.output.pipe(Stream.runForEach(shipper.push));
      return yield* running.exitCode;
    }),
  );

/** Everything from checkout to exit code. Never fails: problems become a failed outcome. */
const runWorkflow = Effect.fn("executor.runWorkflow")(
  function* (claimed: ClaimedRun, stateDir: string, portBase: number, shipper: LogShipper) {
    const settings = yield* ExecutorSettings;
    const workspaces = yield* Workspaces;
    const runtimes = yield* Runtimes;
    const { run, automation } = claimed;

    const workspace = yield* workspaces.prepare({
      run,
      automation,
      log: (line) => systemLine(shipper, line),
    });
    const config = yield* loadAutoConfig(workspace.dir, automation.autoDir);
    const adapter = yield* runtimes.forConfig(config);
    const env = workflowEnv({
      claimed,
      baseEnv: settings.baseEnv,
      workdir: workspace.dir,
      autoDir: automation.autoDir,
      runtime: config.runtime,
      stateDir,
      portBase,
      apiUrl: settings.apiUrl,
    });
    const spec = (command: string): ProcessSpec => ({ command, cwd: workspace.dir, env });

    const steps = Effect.gen(function* () {
      const setup = config.setup?.trim() ?? "";
      if (setup !== "") {
        yield* systemLine(shipper, `setup: ${setup}`);
        const code = yield* runCommand(adapter, spec(setup), shipper);
        if (code !== 0) return failed(`setup exited with code ${code}`, code);
      }
      yield* systemLine(shipper, `run: ${config.run}`);
      const code = yield* runCommand(adapter, spec(config.run), shipper);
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
  (effect, _claimed, _stateDir, _portBase, shipper) =>
    effect.pipe(
      Effect.catch((error) =>
        systemLine(shipper, error.message).pipe(Effect.as(failed(error.message))),
      ),
    ),
);

/** Runs a claimed run to its end and reports it, unless its lease is lost. */
export const executeRun = Effect.fn("executor.executeRun")(function* (
  claimed: ClaimedRun,
  slot: number,
) {
  const settings = yield* ExecutorSettings;
  const client = yield* ExecutorClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { run } = claimed;

  const secrets = claimed.secrets.map((secret) => Redacted.value(secret.value));
  const shipper = yield* makeLogShipper({
    // A batch the server refuses (4xx other than a lost lease) would be refused
    // again, so it is dropped rather than retried ahead of every later line.
    send: (chunks) =>
      client.appendLogs(run, chunks).pipe(
        Effect.catchIf(
          (error) => error._tag === "ExecutorClientError" && !isTransient(error),
          (error) =>
            Effect.logWarning(
              `dropped ${chunks.length} log chunks of ${run.id} the server refused: ${error.message}`,
            ),
        ),
      ),
    secrets,
    interval: settings.logFlushInterval,
  });
  const stop = yield* Deferred.make<"cancelled" | "lost">();
  // When the lease surely ends unless a beat gets through: `leaseMs` after the
  // last beat the server confirmed was sent (it extends the lease on receipt).
  const leaseDeadline = yield* Ref.make((yield* Clock.currentTimeMillis) + claimed.leaseMs);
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

  const stateDir = path.join(settings.stateRoot, run.id);
  if (claimed.resume) {
    yield* systemLine(shipper, `attempt ${run.attempt}: resuming with the state in ${stateDir}`);
  }
  const workflow = fs.makeDirectory(stateDir, { recursive: true }).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        Effect.succeed(failed(`could not create the state dir: ${error.message}`)),
      onSuccess: () =>
        runWorkflow(claimed, stateDir, settings.portRangeStart + slot * PORTS_PER_SLOT, shipper),
    }),
  );

  const result = yield* Effect.raceFirst(workflow, Deferred.await(stop));
  if (result === "lost") {
    yield* Effect.logWarning(`lost the lease of ${run.id}; stopped it without reporting`);
    return;
  }
  const outcome: Outcome =
    result === "cancelled"
      ? { status: "cancelled", exitCode: null, error: null }
      : { ...result, error: result.error === null ? null : maskSecrets(result.error, secrets) };
  if (result === "cancelled") yield* systemLine(shipper, "cancelled on request");
  yield* shipper.flush;
  // Set when a finish got no answer: it may have landed, so a later 409 is likely its own.
  const mayHaveLanded = yield* Ref.make(false);
  yield* client.finish(run, outcome).pipe(
    Effect.tapError((error) =>
      error._tag === "ExecutorClientError" && error.status === null
        ? Ref.set(mayHaveLanded, true)
        : Effect.void,
    ),
    // A finish lost to a network blip would rerun the whole workflow after the lease expires.
    Effect.retry({
      times: FINISH_RETRIES,
      schedule: Schedule.exponential("200 millis"),
      while: (error) => error._tag === "ExecutorClientError" && isTransient(error),
    }),
    Effect.catch((error) =>
      Effect.gen(function* () {
        if (error._tag === "ExecutorClientError") {
          return yield* Effect.logWarning(`could not finish ${run.id}: ${error.message}`);
        }
        if (yield* Ref.get(mayHaveLanded)) {
          return yield* Effect.logInfo(
            `${run.id} is no longer leased: an earlier finish without an answer probably landed`,
          );
        }
        yield* Effect.logWarning(`could not finish ${run.id}: lease lost`);
      }),
    ),
  );
}, Effect.scoped);
