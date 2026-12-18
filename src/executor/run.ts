/**
 * Executes one automation's workflow as an ordinary program.
 *
 * `.auto/auto.config.ts` (typed by `@auto/sdk`) declares the runtime tier, an
 * optional setup command, the run command and a timeout. The repository is
 * either a local directory (run in place) or a git URL (cloned to a temp
 * directory). Commands inherit the process environment, the operator-defined
 * automation env, and the `AUTO_*` variables: the event as `AUTO_EVENT` JSON,
 * the run and automation ids, the workdir and the `.auto` folder.
 */
import * as Schema from "effect/Schema";
import { AutoConfig } from "@auto/sdk";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_AUTO_DIR } from "../domain/Automation.ts";
import type { ExecutorRequest } from "../domain/Executor.ts";
import type { WorkflowResult } from "../domain/Run.ts";

const DEFAULT_TIMEOUT_SECONDS = 60;
const MAX_TIMEOUT_SECONDS = 3600;

const CONFIG_FILES = ["auto.config.ts", "auto.config.js", "auto.config.mjs"];

export type ParsedTimeout =
  | { readonly ok: true; readonly seconds: number }
  | { readonly ok: false; readonly error: string };

export const parseTimeoutSeconds = (value: string | undefined): ParsedTimeout => {
  if (value === undefined || value.trim() === "") {
    return { ok: true, seconds: DEFAULT_TIMEOUT_SECONDS };
  }
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(value.trim());
  if (match === null) return { ok: false, error: `invalid timeout "${value}"` };
  const amount = Number(match[1]);
  const unit = match[2];
  const seconds =
    unit === "ms"
      ? amount / 1000
      : unit === "s"
        ? amount
        : unit === "m"
          ? amount * 60
          : amount * 3600;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return { ok: false, error: `invalid timeout "${value}"` };
  }
  return { ok: true, seconds: Math.min(MAX_TIMEOUT_SECONDS, Math.max(1, Math.ceil(seconds))) };
};

export const isGitRepo = (repo: string): boolean =>
  /^(https?:\/\/|git@|ssh:\/\/|file:\/\/)/.test(repo) || repo.endsWith(".git");

const failed = (error: string, partial: Partial<WorkflowResult> = {}): WorkflowResult => ({
  status: "failed",
  exitCode: partial.exitCode ?? null,
  stdout: partial.stdout ?? "",
  stderr: partial.stderr ?? "",
  error,
});

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const baseEnv = (): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
};

type ExecOutcome = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
};

const execCommand = async (
  command: string,
  cwd: string,
  env: Record<string, string>,
  timeoutSeconds: number,
): Promise<ExecOutcome> => {
  const proc = Bun.spawn({
    cmd: ["sh", "-c", command],
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutSeconds * 1000);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  return { exitCode, stdout, stderr, timedOut };
};

const readConfig = async (
  workdir: string,
  autoDir: string,
  runId: string,
): Promise<{ ok: true; config: typeof AutoConfig.Type } | { ok: false; error: string }> => {
  const configDir = path.join(workdir, autoDir);
  let configPath: string | undefined;
  for (const name of CONFIG_FILES) {
    const candidate = path.join(configDir, name);
    try {
      await fs.access(candidate);
      configPath = candidate;
      break;
    } catch {
      // try the next filename
    }
  }
  if (configPath === undefined) {
    return { ok: false, error: `no ${CONFIG_FILES.join("/")} in ${autoDir} (${configDir})` };
  }
  try {
    const moduleUrl = `${pathToFileURL(configPath).href}?run=${encodeURIComponent(runId)}`;
    const loaded: unknown = await import(moduleUrl);
    const config = Schema.decodeUnknownSync(Schema.Struct({ default: AutoConfig }))(loaded).default;
    return { ok: true, config };
  } catch (error) {
    return {
      ok: false,
      error: `could not load ${autoDir}/${path.basename(configPath)}: ${errorText(error)}`,
    };
  }
};

/** Runs one workflow to completion. Never throws: errors become a failed result. */
export const runWorkflow = async (input: ExecutorRequest): Promise<WorkflowResult> => {
  const { runId, automation, event } = input;
  const repo = automation.repo.trim();
  if (repo.length === 0) return failed("automation has no repo");

  const autoDir = automation.autoDir.trim() === "" ? DEFAULT_AUTO_DIR : automation.autoDir.trim();
  let workdir: string;
  let cleanup: (() => Promise<void>) | undefined;

  if (isGitRepo(repo)) {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "auto-run-"));
    workdir = temp;
    cleanup = async () => {
      await fs.rm(temp, { recursive: true, force: true });
    };
    const cloned = await execCommand(
      `git clone --depth 1 ${JSON.stringify(repo)} .`,
      temp,
      baseEnv(),
      120,
    );
    if (cloned.exitCode !== 0 || cloned.timedOut) {
      await cleanup();
      return failed(
        `git clone failed${cloned.timedOut ? " (timeout)" : ` with exit code ${cloned.exitCode}`}`,
        {
          exitCode: cloned.exitCode,
          stdout: cloned.stdout,
          stderr: cloned.stderr,
        },
      );
    }
  } else {
    const source = path.resolve(process.cwd(), repo);
    try {
      const stat = await fs.stat(source);
      if (!stat.isDirectory()) {
        return failed(`repo path is not a directory: ${source}`);
      }
    } catch {
      return failed(`repo path does not exist: ${source}`);
    }
    workdir = source;
  }

  try {
    const loaded = await readConfig(workdir, autoDir, runId);
    if (!loaded.ok) return failed(loaded.error);
    const config = loaded.config;

    const timeout = parseTimeoutSeconds(config.timeout);
    if (!timeout.ok) return failed(timeout.error);
    const timeoutSeconds = timeout.seconds;

    let eventJson = "{}";
    try {
      eventJson = JSON.stringify(event ?? {});
    } catch {
      eventJson = "{}";
    }

    const env = baseEnv();
    for (const { key, value } of automation.env) {
      const trimmed = key.trim();
      if (trimmed.length > 0) env[trimmed] = value;
    }
    env.AUTO_EVENT = eventJson;
    env.AUTO_RUN_ID = runId;
    env.AUTO_AUTOMATION_ID = automation.id;
    env.AUTO_AUTOMATION_NAME = automation.name;
    env.AUTO_WORKDIR = workdir;
    env.AUTO_AUTO_DIR = autoDir;
    env.AUTO_RUNTIME = config.runtime;

    let stdout = "";
    let stderr = "";

    if (config.setup !== undefined && config.setup.trim().length > 0) {
      const setup = await execCommand(config.setup, workdir, env, timeoutSeconds);
      const setupStdout = setup.stdout;
      const setupStderr = setup.stderr;
      stdout += setupStdout;
      stderr += setupStderr;
      if (setup.timedOut) {
        return failed(`setup timed out after ${timeoutSeconds}s`, {
          exitCode: setup.exitCode,
          stdout,
          stderr,
        });
      }
      if (setup.exitCode !== 0) {
        return failed(`setup exited with code ${setup.exitCode}`, {
          exitCode: setup.exitCode,
          stdout,
          stderr,
        });
      }
    }

    const run = await execCommand(config.run, workdir, env, timeoutSeconds);
    stdout += run.stdout;
    stderr += run.stderr;
    if (run.timedOut) {
      return failed(`workflow timed out after ${timeoutSeconds}s`, {
        exitCode: run.exitCode,
        stdout,
        stderr,
      });
    }
    const ok = run.exitCode === 0;
    return {
      status: ok ? "succeeded" : "failed",
      exitCode: run.exitCode,
      stdout,
      stderr,
      error: ok ? null : `workflow exited with code ${run.exitCode}`,
    };
  } catch (error) {
    return failed(`executor error: ${errorText(error)}`);
  } finally {
    if (cleanup !== undefined) await cleanup();
  }
};
