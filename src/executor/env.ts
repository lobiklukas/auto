/** The environment of a workflow process: base env, plain env, secrets, then the `AUTO_*` contract. */
import type { Runtime } from "@auto/sdk";
import { Redacted } from "effect";
import type { ClaimedRun } from "../domain/Executor.ts";

export type WorkflowEnvInput = {
  readonly claimed: ClaimedRun;
  /** The worker's own env, without its `AUTO_*` settings. */
  readonly baseEnv: Readonly<Record<string, string>>;
  readonly workdir: string;
  readonly autoDir: string;
  readonly runtime: Runtime;
  readonly stateDir: string;
  readonly traceFile: string;
  readonly portBase: number;
  readonly apiUrl: string;
};

const eventJson = (event: unknown): string => JSON.stringify(event ?? {});

export const workflowEnv = (input: WorkflowEnvInput): Record<string, string> => {
  const { run, automation, secrets } = input.claimed;
  const env: Record<string, string> = { ...input.baseEnv };
  for (const variable of automation.env) env[variable.key] = variable.value;
  for (const secret of secrets) env[secret.env] = Redacted.value(secret.value);
  return {
    ...env,
    AUTO_EVENT: eventJson(run.event),
    AUTO_RUN_ID: run.id,
    AUTO_AUTOMATION_ID: automation.id,
    AUTO_AUTOMATION_NAME: automation.name,
    AUTO_WORKDIR: input.workdir,
    AUTO_AUTO_DIR: input.autoDir,
    AUTO_RUNTIME: input.runtime,
    AUTO_ATTEMPT: String(run.attempt),
    AUTO_STATE_DIR: input.stateDir,
    AUTO_TRACE_FILE: input.traceFile,
    AUTO_PORT_BASE: String(input.portBase),
    AUTO_URL: input.apiUrl,
  };
};
