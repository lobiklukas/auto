/**
 * `runtime: "container"`: one container per attempt, started idle from the
 * config's image, with the setup and run commands `docker exec`ed into it.
 * Closing the session's scope (end, cancel, timeout or a lost lease) removes
 * the run's containers and compose projects.
 */
import type { ContainerConfig } from "@auto/sdk";
import { Effect, FileSystem, Option, Path, Result, Schema, SynchronizedRef } from "effect";
import { DockerCli } from "../docker/cli.ts";
import { removeRunResources } from "../docker/cleanup.ts";
import {
  cacheMount,
  containerName,
  containerRunArgs,
  DOCKER_SOCKET,
  socketGroupProbeArgs,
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

const SocketGroup = Schema.NumberFromString.pipe(Schema.check(Schema.isInt()));

export const makeContainerRuntime = Effect.gen(function* () {
  const settings = yield* ExecutorSettings;
  const docker = yield* DockerCli;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const images = yield* makeImageResolver;
  /** The socket's group belongs to the daemon's host, not to an image: asked once per worker. */
  const socketGroup = yield* SynchronizedRef.make(Option.none<number>());

  const probeSocketGid = Effect.fn("ContainerRuntime.probeSocketGid")(function* (
    context: RuntimeContext,
    image: string,
  ) {
    const stdout = yield* docker.run(
      socketGroupProbeArgs({ image, runId: context.run.id, workerId: settings.workerId }),
    );
    return yield* Schema.decodeUnknownEffect(SocketGroup)(stdout.trim()).pipe(
      Effect.mapError(
        (issue) =>
          new RuntimeError({
            message: `could not read the group of ${DOCKER_SOCKET} in ${image}: ${issue.message}`,
          }),
      ),
    );
  });

  /** A failed probe is not kept, so the next run asks again. */
  const dockerSocketGid = (context: RuntimeContext, image: string) =>
    SynchronizedRef.modifyEffect(socketGroup, (known) =>
      Option.match(known, {
        onSome: (gid) => Effect.succeed([gid, known] as const),
        onNone: () =>
          probeSocketGid(context, image).pipe(
            Effect.map((gid) => [gid, Option.some(gid)] as const),
          ),
      }),
    );

  const open = Effect.fn("ContainerRuntime.open")(
    function* (config: ContainerConfig, context: RuntimeContext) {
      const { run, automation, workspace, stateDir } = context;
      const envFile = formatEnvFile(context.env);
      if (Result.isFailure(envFile)) return yield* new RuntimeError({ message: envFile.failure });
      const caches = (config.cache ?? []).map((entry) => cacheMount(automation.id, entry));

      const image = yield* images.resolve({ config, workdir: workspace.dir, log: context.log });
      const name = containerName(run.id, run.attempt);
      // An earlier attempt's container (its worker lost the lease) is stopped first.
      yield* removeRunResources(run.id);
      yield* Effect.addFinalizer(() =>
        removeRunResources(run.id).pipe(
          Effect.catch((error) =>
            Effect.logWarning(`could not remove the containers of ${run.id}: ${error.message}`),
          ),
          Effect.provideService(DockerCli, docker),
        ),
      );
      const socketGid = config.docker === true ? yield* dockerSocketGid(context, image) : null;

      yield* Effect.scoped(
        Effect.gen(function* () {
          const envPath = yield* writeEnvFile(envFile.success);
          yield* context.log(`starting container ${name} from ${image}`);
          yield* docker.run(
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
              caches,
              dockerSocketGid: socketGid,
              envFile: envPath,
            }),
          );
        }),
      ).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );

      // A new volume's root is owned by root (or the image's owner of the path).
      if (settings.containerUser !== null && caches.length > 0) {
        yield* docker.run([
          "exec",
          "--user",
          "0",
          name,
          "chown",
          settings.containerUser,
          ...caches.map((cache) => cache.path),
        ]);
      }

      return {
        start: Effect.fn("ContainerRuntime.start")(function* (command: string) {
          return yield* docker.start([
            "exec",
            "--workdir",
            workspace.dir,
            name,
            "sh",
            "-c",
            command,
          ]);
        }),
      };
    },
    Effect.provideService(DockerCli, docker),
  );

  return (config: ContainerConfig): RuntimeAdapter => ({
    runtime: "container",
    baseEnv: CONTAINER_BASE_ENV,
    open: (context) => open(config, context),
  });
});
