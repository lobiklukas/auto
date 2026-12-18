import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { ExecutorSettings } from "../settings.ts";
import { testSettings } from "../testing.ts";
import { DockerCli, DockerCliLive } from "./cli.ts";

/** Whether `DockerCliLive` finds a docker CLI on `path` alone. */
const installedOn = (path: string) =>
  DockerCli.pipe(
    Effect.flatMap((docker) => docker.installed),
    Effect.provide(
      DockerCliLive.pipe(
        Layer.provide(
          Layer.succeed(ExecutorSettings, testSettings(path, { baseEnv: { PATH: path } })),
        ),
      ),
    ),
  );

describe("DockerCliLive", () => {
  it.live("is installed when a docker CLI is on the PATH, whether or not it succeeds", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const empty = yield* fs.makeTempDirectoryScoped({ prefix: "auto-docker-" });
      expect(yield* installedOn(empty)).toBe(false);

      const withDocker = yield* fs.makeTempDirectoryScoped({ prefix: "auto-docker-" });
      yield* fs.writeFileString(`${withDocker}/docker`, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      expect(yield* installedOn(withDocker)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
