/**
 * Removing what a run left in Docker: its containers (label `auto.run`), and
 * every compose project it started (label `com.docker.compose.project`
 * `auto-<runId>` or `auto-<runId>-<suffix>`) with their containers, volumes
 * and networks. Each removal is best-effort, so one failure leaves no more
 * behind than it must.
 */
import { Effect, HashSet, Schema } from "effect";
import { RunId } from "../../domain/Ids.ts";
import { DockerCli } from "./cli.ts";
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

const isRunProject = (project: string, runId: RunId): boolean => {
  const prefix = composeProjectPrefix(runId);
  return project === prefix || project.startsWith(`${prefix}-`);
};

/** `<id>\t<project>` lines → the ids whose project belongs to the run. */
const ofRunProjects = (stdout: string, runId: RunId): ReadonlyArray<string> =>
  lines(stdout).flatMap((line) => {
    const [id = "", project = ""] = line.split("\t");
    return isRunProject(project, runId) ? [id] : [];
  });

const listed = (kind: "container" | "volume" | "network") => {
  const key = kind === "volume" ? "{{.Name}}" : "{{.ID}}";
  const format = `${key}\t{{.Label "${COMPOSE_PROJECT_LABEL}"}}`;
  return kind === "container"
    ? ["ps", "--all", "--filter", `label=${COMPOSE_PROJECT_LABEL}`, "--format", format]
    : [kind, "ls", "--filter", `label=${COMPOSE_PROJECT_LABEL}`, "--format", format];
};

export const removeRunResources = Effect.fn("removeRunResources")(function* (runId: RunId) {
  const docker = yield* DockerCli;
  const [own, composed, volumes, networks] = yield* Effect.all(
    [
      docker.run(["ps", "--all", "--quiet", "--filter", `label=${RUN_LABEL}=${runId}`]),
      docker.run(listed("container")),
      docker.run(listed("volume")),
      docker.run(listed("network")),
    ],
    { concurrency: "unbounded" },
  );
  const remove = (what: string, ids: ReadonlyArray<string>, args: ReadonlyArray<string>) =>
    ids.length === 0
      ? Effect.void
      : docker
          .run([...args, ...ids])
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning(`could not remove the ${what} of ${runId}: ${error.message}`),
            ),
          );
  const containers = [...new Set([...lines(own), ...ofRunProjects(composed, runId)])];
  yield* remove("containers", containers, ["rm", "--force", "--volumes"]);
  // Volumes and networks after the containers that use them.
  yield* Effect.all(
    [
      remove("volumes", ofRunProjects(volumes, runId), ["volume", "rm", "--force"]),
      remove("networks", ofRunProjects(networks, runId), ["network", "rm"]),
    ],
    { concurrency: "unbounded", discard: true },
  );
});

/**
 * Removes the resources of every run this worker's containers belong to but
 * that it does not hold. `held` is read after the listing, so a run claimed
 * meanwhile is never taken for an orphan. Answers the runs it cleaned up.
 */
export const removeOrphans = Effect.fn("removeOrphans")(function* (
  workerId: string,
  held: Effect.Effect<HashSet.HashSet<RunId>>,
) {
  const docker = yield* DockerCli;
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
  const holding = yield* held;
  const orphans = [...new Set(runs)]
    .filter(Schema.is(RunId))
    .filter((runId) => !HashSet.has(holding, runId));
  yield* Effect.forEach(
    orphans,
    (runId) =>
      removeRunResources(runId).pipe(
        Effect.catch((error) =>
          Effect.logWarning(`could not remove the containers of ${runId}: ${error.message}`),
        ),
      ),
    { discard: true },
  );
  return orphans;
});
