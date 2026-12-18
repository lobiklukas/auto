/**
 * The `docker run` arguments of a run's container, and the names and labels
 * cleanup finds it by. Pure, so every flag is checked by a unit test.
 */
import type { ContainerResources } from "@auto/sdk";
import { Result } from "effect";
import type { AutomationId, RunId } from "../../domain/Ids.ts";

export const RUN_LABEL = "auto.run";
export const WORKER_LABEL = "auto.worker";
export const COMPOSE_PROJECT_LABEL = "com.docker.compose.project";
export const DOCKER_SOCKET = "/var/run/docker.sock";

export const containerName = (runId: RunId, attempt: number): string => `auto-${runId}-${attempt}`;

/** A compose project the run starts is named `auto-<runId>` or `auto-<runId>-<anything>`. */
export const composeProjectPrefix = (runId: RunId): string => `auto-${runId}`;

export type CacheMount = { readonly volume: string; readonly path: string };

const CACHE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** `"name:/path"` → the automation's named volume `auto-cache-<automationId>-<name>` at `/path`. */
export const parseCacheEntry = (
  automationId: AutomationId,
  entry: string,
): Result.Result<CacheMount, string> => {
  const separator = entry.indexOf(":");
  const name = entry.slice(0, separator);
  const path = entry.slice(separator + 1);
  if (separator < 0 || !CACHE_NAME.test(name) || !path.startsWith("/") || /[:,]/.test(path)) {
    return Result.fail(`invalid cache entry "${entry}": use "name:/absolute/path"`);
  }
  return Result.succeed({ volume: `auto-cache-${automationId}-${name}`, path });
};

/** A host directory mounted read-write at the same absolute path inside the container. */
const samePath = (dir: string): ReadonlyArray<string> => [
  "--mount",
  `type=bind,source=${dir},target=${dir}`,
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
  readonly mirrorDir: string | null;
  readonly resources: ContainerResources | undefined;
  readonly caches: ReadonlyArray<CacheMount>;
  /** The Docker socket's group when the run may drive Docker (`docker: true`). */
  readonly dockerSocketGid: number | null;
  readonly envFile: string;
};

/**
 * `docker run` for a container that idles until the run's commands are
 * `docker exec`ed into it. The workdir, the state dir and a worktree's mirror
 * keep their host paths, because a workflow that drives Docker through the
 * host's socket passes host paths to its own bind mounts.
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
  "--add-host=host.docker.internal:host-gateway",
  ...(spec.resources?.cpus === undefined ? [] : ["--cpus", String(spec.resources.cpus)]),
  ...(spec.resources?.memory === undefined ? [] : ["--memory", spec.resources.memory]),
  ...samePath(spec.workdir),
  ...samePath(spec.stateDir),
  ...(spec.mirrorDir === null ? [] : samePath(spec.mirrorDir)),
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
