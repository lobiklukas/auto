/**
 * Test-only Bun entry point: decodes one executor request from
 * `RUN_WORKFLOW_INPUT`, runs its workflow and writes the result as JSON.
 *
 * `runWorkflow` spawns commands with `Bun.spawn`, so Node-hosted Vitest invokes
 * it through this script instead of calling it in-process.
 */
import { Schema } from "effect";
import { ExecutorRequest } from "../../domain/Executor.ts";
import { runWorkflow } from "../run.ts";

const raw = process.env.RUN_WORKFLOW_INPUT;
if (raw === undefined || raw.trim() === "") {
  throw new Error("RUN_WORKFLOW_INPUT is required");
}

const request = Schema.decodeUnknownSync(ExecutorRequest)(JSON.parse(raw));
const result = await runWorkflow(request);
process.stdout.write(JSON.stringify(result));
