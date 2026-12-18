/** The wire contract between the control plane and the executor process. */
import { Schema } from "effect";
import { Automation } from "./Automation.ts";
import { RunId } from "./Ids.ts";

export const ExecutorRequest = Schema.Struct({
  runId: RunId,
  automation: Automation,
  event: Schema.Unknown,
});
export type ExecutorRequest = typeof ExecutorRequest.Type;
