/** The executor boundary: what a trigger hands the executor and what it gets back. */
import * as Effect from "effect/Effect";
import { Context, Schema } from "effect";
import type { ExecutorRequest } from "../domain/Executor.ts";
import type { WorkflowResult } from "../domain/Run.ts";

export class ExecutorError extends Schema.TaggedError<ExecutorError>()("ExecutorError", {
  message: Schema.String,
}) {}

export type ExecutorInput = ExecutorRequest;

export type ExecutorShape = {
  readonly run: (input: ExecutorInput) => Effect.Effect<WorkflowResult, ExecutorError>;
};

export class Executor extends Context.Service<Executor, ExecutorShape>()("auto/Executor") {}
