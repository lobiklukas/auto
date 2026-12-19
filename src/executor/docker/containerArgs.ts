/**
 * The `docker run` arguments of a run's container, and the names and labels
 * cleanup finds it by. Pure, so every flag is checked by a unit test.
 */
import type { ContainerResources } from "@auto/sdk";
import type { AutomationId, RunId } from "../../domain/Ids.ts";

export const RUN_LABEL = "auto.run";
export const WORKER_LABEL = "auto.worker";
export const COMPOSE_PROJECT_LABEL = "com.docker.compose.project";
export const DOCKER_SOCKET = "/var/run/docker.sock";

export const containerName = (runId: RunId, attempt: number): string => `auto-${runId}-${attempt}`;

/** A compose project the run starts is named `auto-<runId>` or `auto-<runId>-<anything>`. */
export const composeProjectPrefix = (runId: RunId): string => `auto-${runId}`;

export type CacheMount = { readonly volume: string; readonly path: string };

/** `"name:/path"` (the config schema checks the form) → the automation's volume `auto-cache-<automationId>-<name>` at `/path`. */
export const cacheMount = (automationId: AutomationId, entry: string): CacheMount => {
  const separator = entry.indexOf(":");
  return {
    volume: `auto-cache-${automationId}-${entry.slice(0, separator)}`,
    path: entry.slice(separator + 1),
  };
};

/** A host directory mounted at the same absolute path inside the container. */
const samePath = (
  dir: string,
  access: "read-write" | "read-only" = "read-write",
): ReadonlyArray<string> => [
  "--mount",
  `type=bind,source=${dir},target=${dir}${access === "read-only" ? ",readonly" : ""}`,
];

export type ContainerSpec = {
  readonly name: string;
  readonly image: string;
  readonly runId: RunId;
  readonly workerId: string;
  /** `uid:gid`, or null to keep the image's user. */
  readonly user: string | null;
  readonly workdir: string;
  readonly stateDir: string;
  /** The mirror a checkout borrows its objects from; mounted read-only. */
  readonly mirrorDir: string | null;
  readonly resources: ContainerResources | undefined;
  readonly caches: ReadonlyArray<CacheMount>;
  /** The Docker socket's group when the run may drive Docker (`docker: true`). */
  readonly dockerSocketGid: number | null;
  readonly envFile: string;
};

/**
 * `docker run` for a container that idles until the run's commands are
 * `docker exec`ed into it. The workdir, the state dir and a checkout's mirror
 * keep their host paths, because a workflow that drives Docker through the
 * host's socket passes host paths to its own bind mounts, and the checkout's
 * git finds the mirror's objects by their host path.
 */
export const containerRunArgs = (spec: ContainerSpec): ReadonlyArray<string> => [
  "run",
  "--detach",
  "--init",
  "--name",
  spec.name,
  "--label",
  `${RUN_LABEL}=${spec.runId}`,
  "--label",
  `${WORKER_LABEL}=${spec.workerId}`,
  ...(spec.user === null ? [] : ["--user", spec.user]),
  // A setuid binary in the image cannot make the run root inside the container.
  "--security-opt",
  "no-new-privileges",
  "--add-host=host.docker.internal:host-gateway",
  // A crashing process would otherwise leave a core file in the run's checkout, where it looks like a change.
  "--ulimit",
  "core=0",
  ...(spec.resources?.cpus === undefined ? [] : ["--cpus", String(spec.resources.cpus)]),
  ...(spec.resources?.memory === undefined ? [] : ["--memory", spec.resources.memory]),
  ...samePath(spec.workdir),
  ...samePath(spec.stateDir),
  ...(spec.mirrorDir === null ? [] : samePath(spec.mirrorDir, "read-only")),
  ...spec.caches.flatMap((cache) => [
    "--mount",
    `type=volume,source=${cache.volume},target=${cache.path}`,
  ]),
  ...(spec.dockerSocketGid === null
    ? []
    : [...samePath(DOCKER_SOCKET), "--group-add", String(spec.dockerSocketGid)]),
  "--env-file",
  spec.envFile,
  "--workdir",
  spec.workdir,
  "--entrypoint",
  "tail",
  spec.image,
  "-f",
  "/dev/null",
];

/**
 * `docker run` that prints the Docker socket's group as the daemon's host
 * sees it, which is what a run container gets. The worker's own view can
 * differ (a VM-backed daemon such as colima or Docker Desktop), so it asks
 * the daemon, in the run's image, labelled as the run's.
 */
export const socketGroupProbeArgs = (input: {
  readonly image: string;
  readonly runId: RunId;
  readonly workerId: string;
}): ReadonlyArray<string> => [
  "run",
  "--rm",
  "--label",
  `${RUN_LABEL}=${input.runId}`,
  "--label",
  `${WORKER_LABEL}=${input.workerId}`,
  ...samePath(DOCKER_SOCKET),
  "--entrypoint",
  "stat",
  input.image,
  "-c",
  "%g",
  DOCKER_SOCKET,
];
