/**
 * Deleting what a sandbox run left in the cluster: its pods, found by the
 * `auto.run` label. The janitor deletes the pods of runs this worker's label
 * marks but that it no longer holds.
 */
import { Effect, HashSet, Schema } from "effect";
import { RunId } from "../../domain/Ids.ts";
import { RuntimeError } from "../runtime/contract.ts";
import { Kubectl, text } from "./cli.ts";
import { RUN_LABEL, WORKER_LABEL, workerLabelValue } from "./pod.ts";
import type { SandboxSettings } from "./settings.ts";

/** `--context` (when set) and `--namespace`: every kubectl call of the sandbox runtime starts with them. */
export const kubectlScope = (sandbox: SandboxSettings): ReadonlyArray<string> => [
  ...(sandbox.context === null ? [] : ["--context", sandbox.context]),
  "--namespace",
  sandbox.namespace,
];

/** Deletes every pod of the run; with `wait`, returns once they are gone. */
export const deleteRunPods = Effect.fn("deleteRunPods")(function* (
  sandbox: SandboxSettings,
  runId: RunId,
  options: { readonly wait: boolean },
) {
  const kubectl = yield* Kubectl;
  yield* kubectl.run([
    ...kubectlScope(sandbox),
    "delete",
    "pod",
    "--selector",
    `${RUN_LABEL}=${runId}`,
    "--ignore-not-found",
    `--wait=${options.wait}`,
  ]);
});

const PodList = Schema.fromJsonString(
  Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        metadata: Schema.Struct({
          labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
        }),
      }),
    ),
  }),
);

/** A pod list is small; this only bounds what a broken cluster could make the worker hold. */
const MAX_LIST_BYTES = 64 * 1024 * 1024;

/**
 * Deletes the pods of every run this worker's pods belong to but that it does
 * not hold. `held` is read after the listing, so a run claimed meanwhile is
 * never taken for an orphan. Answers the runs it cleaned up.
 */
export const removeOrphanPods = Effect.fn("removeOrphanPods")(function* (
  sandbox: SandboxSettings,
  workerId: string,
  held: Effect.Effect<HashSet.HashSet<RunId>>,
) {
  const kubectl = yield* Kubectl;
  const listed = yield* kubectl.run(
    [
      ...kubectlScope(sandbox),
      "get",
      "pods",
      "--selector",
      `${WORKER_LABEL}=${workerLabelValue(workerId)}`,
      "--output",
      "json",
    ],
    { maxOutputBytes: MAX_LIST_BYTES },
  );
  const pods = yield* Schema.decodeUnknownEffect(PodList)(text(listed)).pipe(
    Effect.mapError(
      (issue) =>
        new RuntimeError({ message: `kubectl get pods: unreadable list: ${issue.message}` }),
    ),
  );
  const holding = yield* held;
  const runs = new Set(pods.items.map((pod) => pod.metadata.labels?.[RUN_LABEL]));
  const orphans = [...runs]
    .filter(Schema.is(RunId))
    .filter((runId) => !HashSet.has(holding, runId));
  yield* Effect.forEach(
    orphans,
    (runId) =>
      deleteRunPods(sandbox, runId, { wait: false }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(`could not delete the pods of ${runId}: ${error.message}`),
        ),
      ),
    { discard: true },
  );
  return orphans;
});
