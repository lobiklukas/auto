/**
 * The image of a container run: `image` is pulled when the host lacks it;
 * `dockerfile` is built with its own directory as the context and tagged by
 * a hash of that directory, so an unchanged one is not built again. Every
 * attempt reads the whole directory, so a Dockerfile belongs in a directory
 * of its own (`.auto/`), not at the repository's root. Work on one image or
 * tag is serialized.
 */
import type { ContainerConfig } from "@auto/sdk";
import { Effect, FileSystem, Option, Path, type PlatformError, type Scope, Stream } from "effect";
import { createHash } from "node:crypto";
import { makeKeyedMutex } from "../keyedMutex.ts";
import { RuntimeError } from "../runtime/contract.ts";
import { ExecutorSettings } from "../settings.ts";
import { DockerCli } from "./cli.ts";

/** The repository images built from a `dockerfile` are tagged in. */
export const BUILT_IMAGE_REPOSITORY = "auto-image";

/**
 * A hash of the Dockerfile's name and of everything under `dir` as `docker
 * build` sends it: each file's path, mode and contents, and each symlink's
 * path and target (never what it points at).
 */
export const dockerContextHash = Effect.fn("dockerContextHash")(function* (
  dir: string,
  dockerfileName: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hash = createHash("sha256").update(`dockerfile\0${dockerfileName}\0`);
  // By hand rather than a recursive `readDirectory`, which descends into symlinked directories.
  const walk = (relative: string): Effect.Effect<void, PlatformError.PlatformError> =>
    Effect.gen(function* () {
      const names = [...(yield* fs.readDirectory(path.join(dir, relative)))].sort();
      for (const name of names) {
        const entry = path.join(relative, name);
        const file = path.join(dir, entry);
        const target = yield* Effect.option(fs.readLink(file));
        if (Option.isSome(target)) {
          hash.update(`link\0${entry}\0${target.value}\0`);
          continue;
        }
        const info = yield* fs.stat(file);
        if (info.type === "Directory") {
          yield* walk(entry);
        } else if (info.type === "File") {
          hash.update(`file\0${entry}\0${(info.mode & 0o7777).toString(8)}\0`);
          yield* fs
            .stream(file)
            .pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))));
          hash.update("\0");
        }
      }
    });
  yield* walk("");
  return hash.digest("hex").slice(0, 32);
});

export type ImageResolver = {
  /** The image to run `config` in, pulled or built now when missing. */
  readonly resolve: (input: {
    readonly config: ContainerConfig;
    readonly workdir: string;
    readonly log: (line: string) => Effect.Effect<void>;
  }) => Effect.Effect<string, RuntimeError>;
};

export const makeImageResolver: Effect.Effect<
  ImageResolver,
  never,
  DockerCli | ExecutorSettings | FileSystem.FileSystem | Path.Path | Scope.Scope
> = Effect.gen(function* () {
  const docker = yield* DockerCli;
  const settings = yield* ExecutorSettings;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const mutex = yield* makeKeyedMutex;

  const present = (image: string) =>
    docker.run(["image", "inspect", "--format", "{{.Id}}", image]).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  const pull = (image: string, log: (line: string) => Effect.Effect<void>) =>
    mutex(
      image,
      Effect.gen(function* () {
        if (yield* present(image)) return;
        yield* log(`pulling ${image}`);
        yield* docker.run(["pull", "--quiet", image], { timeout: settings.imageTimeout });
      }),
    );

  // The hash reads a directory an earlier attempt could have filled, so it is bounded with the build.
  const build = Effect.fn("ImageResolver.build")(
    function* (workdir: string, dockerfile: string, log: (line: string) => Effect.Effect<void>) {
      const file = path.resolve(workdir, dockerfile);
      const inRepo = path.relative(workdir, file);
      if (inRepo === "" || inRepo.startsWith("..") || path.isAbsolute(inRepo)) {
        return yield* new RuntimeError({
          message: `dockerfile ${dockerfile} is not a file inside the repository`,
        });
      }
      const context = path.dirname(file);
      const hash = yield* dockerContextHash(context, path.basename(file)).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (error) =>
            new RuntimeError({ message: `could not read ${dockerfile}: ${error.message}` }),
        ),
      );
      const tag = `${BUILT_IMAGE_REPOSITORY}:${hash}`;
      yield* mutex(
        tag,
        Effect.gen(function* () {
          if (yield* present(tag)) return;
          yield* log(`building ${dockerfile} as ${tag}`);
          const code = yield* Effect.scoped(
            Effect.gen(function* () {
              const building = yield* docker.start([
                "build",
                "--file",
                file,
                "--tag",
                tag,
                context,
              ]);
              yield* building.output.pipe(Stream.runForEach((line) => log(line.text.trimEnd())));
              return yield* building.exitCode;
            }),
          );
          if (code !== 0) {
            return yield* new RuntimeError({
              message: `docker build of ${dockerfile} failed with exit code ${code}`,
            });
          }
        }),
      );
      return tag;
    },
    (effect, _workdir, dockerfile) =>
      effect.pipe(
        Effect.timeoutOrElse({
          duration: settings.imageTimeout,
          orElse: () =>
            Effect.fail(new RuntimeError({ message: `building ${dockerfile} timed out` })),
        }),
      ),
  );

  const resolve: ImageResolver["resolve"] = Effect.fn("ImageResolver.resolve")(function* ({
    config,
    workdir,
    log,
  }) {
    if (config.image !== undefined) {
      yield* pull(config.image, log);
      return config.image;
    }
    return yield* build(workdir, config.dockerfile, log);
  });

  return { resolve };
});
