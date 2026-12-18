import { afterEach, describe, expect, it } from "vitest";
import { Schema } from "effect";
import type { AutoConfig } from "@auto/sdk";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Automation } from "../domain/Automation.ts";
import { RunId } from "../domain/Ids.ts";
import { WorkflowResult } from "../domain/Run.ts";
import { isGitRepo, parseTimeoutSeconds } from "./run.ts";
import type { ExecutorRequest } from "../domain/Executor.ts";

const EXECUTOR_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(EXECUTOR_DIR, "..", "..");
const RUN_WORKFLOW_CLI = path.join(EXECUTOR_DIR, "__fixtures__", "run-workflow-cli.ts");

const RUN_ID = RunId.make("run_0123456789abcdefghjkmnpqrs");
const AUTOMATION_ID = "aut_0123456789abcdefghjkmnpqrs";

const tempDirs: string[] = [];

const makeTempDir = async (): Promise<string> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "auto-run-test-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const makeWorkflowRepo = async (config: AutoConfig): Promise<string> => {
  const dir = await makeTempDir();
  await fs.mkdir(path.join(dir, ".auto"), { recursive: true });
  await fs.writeFile(
    path.join(dir, ".auto", "auto.config.mjs"),
    `export default ${JSON.stringify(config)};\n`,
    "utf8",
  );
  return dir;
};

const decodeAutomation = (options: {
  readonly repo: string;
  readonly env?: ReadonlyArray<{ readonly key: string; readonly value: string }>;
}): Automation =>
  Schema.decodeUnknownSync(Automation)({
    id: AUTOMATION_ID,
    name: "test automation",
    repo: options.repo,
    autoDir: ".auto",
    env: options.env ?? [],
    createdAt: "2026-01-01T00:00:00.000Z",
  });

const runWorkflowInBun = (input: ExecutorRequest): Promise<WorkflowResult> =>
  new Promise((resolve, reject) => {
    const env: Record<string, string | undefined> = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key !== "GREETING"),
    );
    env.RUN_WORKFLOW_INPUT = JSON.stringify(input);
    const child = spawn("bun", [RUN_WORKFLOW_CLI], {
      cwd: REPO_ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`bun fixture exited with code ${String(code)}: ${stderr}`));
        return;
      }
      try {
        resolve(Schema.decodeUnknownSync(WorkflowResult)(JSON.parse(stdout)));
      } catch (error) {
        reject(new Error(`could not decode workflow result: ${String(error)} (stdout: ${stdout})`));
      }
    });
  });

describe("parseTimeoutSeconds", () => {
  it.each([
    ["30s", 30],
    ["5m", 300],
    ["500ms", 1],
    ["1h", 3600],
  ])("parses %s into %i seconds", (value, expected) => {
    expect(parseTimeoutSeconds(value)).toEqual({ ok: true, seconds: expected });
  });

  it("defaults to 60 seconds when unset or blank", () => {
    expect(parseTimeoutSeconds(undefined)).toEqual({ ok: true, seconds: 60 });
    expect(parseTimeoutSeconds("")).toEqual({ ok: true, seconds: 60 });
    expect(parseTimeoutSeconds("   ")).toEqual({ ok: true, seconds: 60 });
  });

  it("caps at 3600 seconds", () => {
    expect(parseTimeoutSeconds("2h")).toEqual({ ok: true, seconds: 3600 });
    expect(parseTimeoutSeconds("3601s")).toEqual({ ok: true, seconds: 3600 });
  });

  it.each(["abc", "0s", "-1s"])("rejects %s", (value) => {
    expect(parseTimeoutSeconds(value)).toEqual({ ok: false, error: `invalid timeout "${value}"` });
  });
});

describe("isGitRepo", () => {
  it.each([
    "https://github.com/example/repo",
    "git@github.com:example/repo",
    "ssh://git@github.com/example/repo",
    "file:///tmp/repo",
    "/tmp/example/repo.git",
  ])("treats %s as a git repository", (repo) => {
    expect(isGitRepo(repo)).toBe(true);
  });

  it("treats a local directory as a repository path", () => {
    expect(isGitRepo("examples/hello-auto")).toBe(false);
  });
});

describe("runWorkflow", () => {
  it("runs the hello-auto workflow with the automation env and event", async () => {
    const result = await runWorkflowInBun({
      runId: RUN_ID,
      automation: decodeAutomation({
        repo: "examples/hello-auto",
        env: [{ key: "GREETING", value: "hola" }],
      }),
      event: { name: "auto" },
    });

    expect(result.status).toBe("succeeded");
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.error).toBeNull();
    expect(result.stdout).toContain("hola, auto!");
    expect(result.stdout).toContain(`run=${RUN_ID}`);
    expect(result.stdout).toContain(`automation=${AUTOMATION_ID}`);
  });

  it("falls back to the workflow's default greeting and world name", async () => {
    const result = await runWorkflowInBun({
      runId: RUN_ID,
      automation: decodeAutomation({ repo: "examples/hello-auto" }),
      event: {},
    });

    expect(result.status).toBe("succeeded");
    expect(result.exitCode).toBe(0);
    expect(result.error).toBeNull();
    expect(result.stdout).toContain("hello, world!");
    expect(result.stdout).toContain(`run=${RUN_ID}`);
  });

  it("reports a failed workflow with its exit code", async () => {
    const repo = await makeWorkflowRepo({
      runtime: "container",
      run: "echo oops >&2; echo failing; exit 3",
    });
    const result = await runWorkflowInBun({
      runId: RUN_ID,
      automation: decodeAutomation({ repo }),
      event: {},
    });

    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(3);
    expect(result.error).toBe("workflow exited with code 3");
    expect(result.stdout).toContain("failing");
    expect(result.stderr).toContain("oops");
  });

  it("fails when the local repository path does not exist", async () => {
    const result = await runWorkflowInBun({
      runId: RUN_ID,
      automation: decodeAutomation({ repo: "examples/does-not-exist-auto" }),
      event: {},
    });

    expect(result.status).toBe("failed");
    expect(result.exitCode).toBeNull();
    expect(result.error).toContain("repo path does not exist");
    expect(result.error).toContain(path.resolve(REPO_ROOT, "examples/does-not-exist-auto"));
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  });

  it("reports setup failures without running the workflow", async () => {
    const repo = await makeWorkflowRepo({
      runtime: "container",
      setup: "echo setting-up; exit 7",
      run: "echo should-not-run",
    });
    const result = await runWorkflowInBun({
      runId: RUN_ID,
      automation: decodeAutomation({ repo }),
      event: {},
    });

    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(7);
    expect(result.error).toBe("setup exited with code 7");
    expect(result.stdout).toContain("setting-up");
    expect(result.stdout).not.toContain("should-not-run");
  });

  it("times out a long-running workflow", async () => {
    const repo = await makeWorkflowRepo({
      runtime: "container",
      run: "sleep 5",
      timeout: "1s",
    });
    const startedAt = Date.now();
    const result = await runWorkflowInBun({
      runId: RUN_ID,
      automation: decodeAutomation({ repo }),
      event: {},
    });

    expect(result.status).toBe("failed");
    expect(result.error).toBe("workflow timed out after 1s");
    expect(Date.now() - startedAt).toBeLessThan(4000);
  });

  it("fails when the repository has no auto config", async () => {
    const repo = await makeTempDir();
    const result = await runWorkflowInBun({
      runId: RUN_ID,
      automation: decodeAutomation({ repo }),
      event: {},
    });

    expect(result.status).toBe("failed");
    expect(result.exitCode).toBeNull();
    expect(result.error).toContain("no auto.config");
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  });
});
