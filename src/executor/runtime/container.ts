/**
 * `runtime: "container"`: one container per attempt, started idle from the
 * config's image, with the setup and run commands `docker exec`ed into it.
 * Closing the session's scope (end, cancel, timeout or a lost lease) removes
 * the run's containers and compose projects.
 */
import { Effect, FileSystem, Path, Result } from "effect";
import { DockerCli, type DockerError } from "../docker/cli.ts";
import { removeRunResources } from "../docker/cleanup.ts";
import {
  containerName,
  containerRunArgs,
  DOCKER_SOCKET,
  parseCacheEntry,
} from "../docker/containerArgs.ts";
import { formatEnvFile, writeEnvFile } from "../docker/envFile.ts";
import { makeImageResolver } from "../docker/image.ts";
import { ExecutorSettings } from "../settings.ts";
import { type RuntimeAdapter, type RuntimeContext, RuntimeError } from "./contract.ts";

/**
 * With `--user` set to the worker's uid, which the image usually does not
 * know, docker sets `HOME=/`, where tools cannot write; the plain env can
 * override this.
 */
const CONTAINER_BASE_ENV = { HOME: "/tmp" };

const failure = (error: DockerError) => new RuntimeError({ message: error.message });

export const makeContainerRuntime = Effect.gen(function* () {
  const settings = yield* ExecutorSettings;
  const docker = yield* DockerCli;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const images = yield* makeImageResolver;

  /** The socket's group as the daemon's host sees it, which is what the container gets. */
  const dockerSocketGid = Effect.fn("ContainerRuntime.dockerSocketGid")(function* (image: string) {
    const stdout = yield* docker
      .run([
        "run",
        "--rm",
        "--mount",
        `type=bind,source=${DOCKER_SOCKET},target=${DOCKER_SOCKET}`,
        "--entrypoint",
        "stat",
        image,
        "-c",
        "%g",
        DOCKER_SOCKET,
      ])
      .pipe(Effect.mapError(failure));
    const gid = Number(stdout.trim());
    if (!Number.isInteger(gid) || stdout.trim() === "") {
      return yield* new RuntimeError({
        message: `could not read the group of ${DOCKER_SOCKET}: ${stdout.trim()}`,
      });
    }
    return gid;
  });

  const open = Effect.fn("ContainerRuntime.open")(function* (context: RuntimeContext) {
    const { run, automation, config, workspace, stateDir } = context;
    const envFile = formatEnvFile(context.env);
    if (Result.isFailure(envFile)) return yield* new RuntimeError({ message: envFile.failure });
    const caches = Result.all(
      (config.cache ?? []).map((entry) => parseCacheEntry(automation.id, entry)),
    );
    if (Result.isFailure(caches)) return yield* new RuntimeError({ message: caches.failure });

    const image = yield* images.resolve({ config, workdir: workspace.dir, log: context.log });
    const name = containerName(run.id, run.attempt);
    // An earlier attempt's container (its worker lost the lease) is stopped first.
    yield* removeRunResources(docker, run.id).pipe(Effect.mapError(failure));
    yield* Effect.addFinalizer(() =>
      removeRunResources(docker, run.id).pipe(
        Effect.catch((error) =>
          Effect.logWarning(`could not remove the containers of ${run.id}: ${error.message}`),
        ),
      ),
    );
    const socketGid = config.docker === true ? yield* dockerSocketGid(image) : null;

    const envPath = path.join(stateDir, `.auto-env-${run.attempt}`);
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* writeEnvFile(envPath, envFile.success);
        yield* context.log(`starting container ${name} from ${image}`);
        yield* docker
          .run(
            containerRunArgs({
              name,
              image,
              runId: run.id,
              workerId: settings.workerId,
              user: settings.containerUser,
              workdir: workspace.dir,
              stateDir,
              mirrorDir: workspace.mirrorDir,
              resources: config.resources,
              caches: caches.success,
              dockerSocketGid: socketGid,
              envFile: envPath,
            }),
          )
          .pipe(Effect.mapError(failure));
      }),
    ).pipe(Effect.provideService(FileSystem.FileSystem, fs));

    // A new volume's root is owned by root (or the image's owner of the path).
    if (settings.containerUser !== null && caches.success.length > 0) {
      yield* docker
        .run([
          "exec",
          "--user",
          "0",
          name,
          "chown",
          settings.containerUser,
          ...caches.success.map((cache) => cache.path),
        ])
        .pipe(Effect.mapError(failure));
    }

    return {
      start: (command: string) =>
        docker
          .start(["exec", "--workdir", workspace.dir, name, "sh", "-c", command])
          .pipe(Effect.mapError(failure)),
    };
  });

  const adapter: RuntimeAdapter = { runtime: "container", baseEnv: CONTAINER_BASE_ENV, open };
  return adapter;
});
