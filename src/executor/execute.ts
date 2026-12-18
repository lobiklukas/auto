/**
 * Executes one claimed run: workspace, `auto.config`, runtime, then the setup
 * and run commands under the config's timeout, with its output streamed to the
 * server. A heartbeat keeps the lease; a requested cancel or a lost lease
 * stops the process (closing its scope kills the process group).
 */
import { DEFAULT_TIMEOUT_MS, parseTimeoutMs } from "@auto/sdk";
import { Deferred, Duration, Effect, FileSystem, Option, Path, Schedule, Stream } from "effect";
import type { ClaimedRun } from "../domain/Executor.ts";
import type { FinishStatus } from "../domain/Run.ts";
import { loadAutoConfig } from "./autoConfig.ts";
import { ExecutorClient, ExecutorClientError } from "./client.ts";
import { workflowEnv } from "./env.ts";
import { type LogShipper, makeLogShipper, maskSecrets } from "./logShipper.ts";
import { type ProcessSpec, type RuntimeAdapter, Runtimes } from "./runtime.ts";
import { ExecutorSettings, PORTS_PER_SLOT } from "./settings.ts";
import { Workspaces } from "./workspace.ts";

export type Outcome = {
  readonly status: FinishStatus;
  readonly exitCode: number | null;
  readonly error: string | null;
};

const failed = (error: string, exitCode: number | null = null): Outcome => ({
  status: "failed",
  exitCode,
  error,
});

const systemLine = (shipper: LogShipper, text: string) =>
  shipper.push({ stream: "system", text: `${text}\n` });

const FINISH_RETRIES = 5;

const formatMs = (ms: number): string => (ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`);

const runCommand = (adapter: RuntimeAdapter, spec: ProcessSpec, shipper: LogShipper) =>
  Effect.scoped(
    Effect.gen(function* () {
      const running = yield* adapter.start(spec);
      yield* running.output.pipe(Stream.runForEach(shipper.push));
      return yield* running.exitCode;
    }),
  );

/** Everything from checkout to exit code. Never fails: problems become a failed outcome. */
const runWorkflow = Effect.fn("executor.runWorkflow")(function* (
  claimed: ClaimedRun,
  stateDir: string,
  portBase: number,
  shipper: LogShipper,
) {
  const settings = yield* ExecutorSettings;
  const workspaces = yield* Workspaces;
  const runtimes = yield* Runtimes;
  const { run, automation } = claimed;

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const workspace = yield* workspaces.prepare({
        run,
        automation,
        log: (line) => systemLine(shipper, line),
      });
      const config = yield* loadAutoConfig(workspace.dir, automation.autoDir);
      const adapter = yield* runtimes.forConfig(config);
      const timeoutMs = parseTimeoutMs(config.timeout) ?? DEFAULT_TIMEOUT_MS;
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

      const timed = yield* steps.pipe(Effect.timeoutOption(timeoutMs));
      return Option.getOrElse(timed, () =>
        failed(`workflow timed out after ${formatMs(timeoutMs)}`),
      );
    }),
  ).pipe(
    Effect.catch((error) =>
      systemLine(shipper, error.message).pipe(Effect.as(failed(error.message))),
    ),
  );
});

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

  yield* Effect.scoped(
    Effect.gen(function* () {
      const secrets = claimed.secrets.map((secret) => secret.value);
      const shipper = yield* makeLogShipper({
        send: (chunks) => client.appendLogs(run.id, chunks),
        secrets,
        interval: settings.logFlushInterval,
      });
      const stop = yield* Deferred.make<"cancelled" | "lost">();
      // A beat never outlasts its interval, so a stalled call cannot starve the next ones of the lease.
      const beatEvery = Duration.millis(Math.max(1, Math.floor(claimed.leaseMs / 3)));
      const heartbeat = client.heartbeat(run.id).pipe(
        Effect.timeoutOrElse({
          duration: beatEvery,
          orElse: () =>
            Effect.fail(new ExecutorClientError({ message: "no response to the heartbeat" })),
        }),
        Effect.flatMap((beat) =>
          beat.cancelRequested ? Deferred.succeed(stop, "cancelled") : Effect.void,
        ),
        Effect.catchTag("LeaseLost", () => Deferred.succeed(stop, "lost")),
        Effect.catchTag("ExecutorClientError", (error) =>
          Effect.logWarning(`heartbeat for ${run.id} failed: ${error.message}`),
        ),
      );
      yield* heartbeat.pipe(Effect.repeat(Schedule.spaced(beatEvery)), Effect.forkScoped);

      const stateDir = path.join(settings.stateRoot, run.id);
      if (claimed.resume) {
        yield* systemLine(
          shipper,
          `attempt ${run.attempt}: resuming with the state in ${stateDir}`,
        );
      }
      const workflow = fs.makeDirectory(stateDir, { recursive: true }).pipe(
        Effect.matchEffect({
          onFailure: (error) =>
            Effect.succeed(failed(`could not create the state dir: ${error.message}`)),
          onSuccess: () =>
            runWorkflow(
              claimed,
              stateDir,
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
      const outcome: Outcome =
        result === "cancelled"
          ? { status: "cancelled", exitCode: null, error: null }
          : { ...result, error: result.error === null ? null : maskSecrets(result.error, secrets) };
      if (result === "cancelled") yield* systemLine(shipper, "cancelled on request");
      yield* shipper.flush;
      yield* client.finish(run.id, outcome).pipe(
        // A finish lost to a network blip would rerun the whole workflow after the lease expires.
        Effect.retry({
          times: FINISH_RETRIES,
          schedule: Schedule.exponential("200 millis"),
          while: (error) => error._tag === "ExecutorClientError",
        }),
        Effect.catch((error) =>
          Effect.logWarning(
            `could not finish ${run.id}: ${error._tag === "LeaseLost" ? "lease lost" : error.message}`,
          ),
        ),
      );
    }),
  );
});
