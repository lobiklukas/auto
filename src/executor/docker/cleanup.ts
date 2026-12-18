/**
 * Removing what a run left in Docker: its containers (label `auto.run`), and
 * every compose project it started (label `com.docker.compose.project` with
 * the prefix `auto-<runId>`) with their containers, volumes and networks.
 */
import { Effect, Schema } from "effect";
import { RunId } from "../../domain/Ids.ts";
import type { DockerCliShape } from "./cli.ts";
import {
  COMPOSE_PROJECT_LABEL,
  composeProjectPrefix,
  RUN_LABEL,
  WORKER_LABEL,
} from "./containerArgs.ts";

const lines = (stdout: string): ReadonlyArray<string> =>
  stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** `<id>\t<project>` lines → the ids whose project belongs to the run. */
const ofRunProjects = (stdout: string, runId: RunId): ReadonlyArray<string> =>
  lines(stdout).flatMap((line) => {
    const [id = "", project = ""] = line.split("\t");
    return project.startsWith(composeProjectPrefix(runId)) ? [id] : [];
  });

const listed = (kind: "container" | "volume" | "network") => {
  const key = kind === "volume" ? "{{.Name}}" : "{{.ID}}";
  const format = `${key}\t{{.Label "${COMPOSE_PROJECT_LABEL}"}}`;
  return kind === "container"
    ? ["ps", "--all", "--filter", `label=${COMPOSE_PROJECT_LABEL}`, "--format", format]
    : [kind, "ls", "--filter", `label=${COMPOSE_PROJECT_LABEL}`, "--format", format];
};

export const removeRunResources = Effect.fn("removeRunResources")(function* (
  docker: DockerCliShape,
  runId: RunId,
) {
  const own = lines(
    yield* docker.run(["ps", "--all", "--quiet", "--filter", `label=${RUN_LABEL}=${runId}`]),
  );
  const composed = ofRunProjects(yield* docker.run(listed("container")), runId);
  const containers = [...new Set([...own, ...composed])];
  if (containers.length > 0) yield* docker.run(["rm", "--force", "--volumes", ...containers]);
  // Volumes and networks after the containers that use them.
  const volumes = ofRunProjects(yield* docker.run(listed("volume")), runId);
  if (volumes.length > 0) yield* docker.run(["volume", "rm", "--force", ...volumes]);
  const networks = ofRunProjects(yield* docker.run(listed("network")), runId);
  if (networks.length > 0) yield* docker.run(["network", "rm", ...networks]);
});

/** Removes the resources of every run this worker's containers belong to but that it no longer holds. */
export const removeOrphans = Effect.fn("removeOrphans")(function* (
  docker: DockerCliShape,
  workerId: string,
  held: ReadonlySet<string>,
) {
  const runs = lines(
    yield* docker.run([
      "ps",
      "--all",
      "--filter",
      `label=${WORKER_LABEL}=${workerId}`,
      "--format",
      `{{.Label "${RUN_LABEL}"}}`,
    ]),
  );
  const orphans = [...new Set(runs)].filter(Schema.is(RunId)).filter((runId) => !held.has(runId));
  yield* Effect.forEach(orphans, (runId) => removeRunResources(docker, runId), { discard: true });
  return orphans;
});
