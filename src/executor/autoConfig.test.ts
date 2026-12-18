import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, FileSystem, Layer, Path } from "effect";
import { loadAutoConfig, runAutoConfig } from "./autoConfig.ts";
import { ExecutorSettings } from "./settings.ts";
import { claimedRun, testSettings } from "./testing.ts";

const layer = Layer.succeed(ExecutorSettings, ExecutorSettings.of(testSettings("/tmp"))).pipe(
  Layer.provideMerge(NodeServices.layer),
);

const repoWithConfig = Effect.fn("test.repoWithConfig")(function* (file: string, source: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-config-" });
  yield* fs.makeDirectory(path.join(dir, ".auto"));
  const write = (text: string) => fs.writeFileString(path.join(dir, ".auto", file), text);
  yield* write(source);
  return { dir, write };
});

describe("loadAutoConfig", () => {
  it.live("loads a TypeScript config that imports @auto/sdk", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const config = yield* loadAutoConfig(path.resolve("examples/hello-auto"), ".auto");
      expect(config).toEqual({
        runtime: "process",
        run: "bun run .auto/workflow.ts",
        timeout: Duration.seconds(30),
      });
    }).pipe(Effect.provide(layer)),
  );

  it.live("sees each edit of the config on the next load", () =>
    Effect.gen(function* () {
      const repo = yield* repoWithConfig(
        "auto.config.mjs",
        'export default { runtime: "process", run: "echo one" };\n',
      );
      expect(yield* loadAutoConfig(repo.dir, ".auto")).toEqual({
        runtime: "process",
        run: "echo one",
        timeout: Duration.seconds(60),
      });
      yield* repo.write('export default { runtime: "process", run: "echo two" };\n');
      expect((yield* loadAutoConfig(repo.dir, ".auto")).run).toBe("echo two");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("reports a config that throws, or exports no valid config", () =>
    Effect.gen(function* () {
      const throwing = yield* repoWithConfig(
        "auto.config.ts",
        'throw new Error("boom in config");\nexport default {};\n',
      );
      expect((yield* Effect.flip(loadAutoConfig(throwing.dir, ".auto"))).message).toBe(
        "could not load .auto/auto.config.ts: error: boom in config",
      );

      const invalid = yield* repoWithConfig("auto.config.js", "export default { run: 1 };\n");
      expect((yield* Effect.flip(loadAutoConfig(invalid.dir, ".auto"))).message).toMatch(
        /^invalid \.auto\/auto\.config\.js: /,
      );

      const tooLong = yield* repoWithConfig(
        "auto.config.js",
        'export default { runtime: "process", run: "echo", timeout: "13h" };\n',
      );
      expect((yield* Effect.flip(loadAutoConfig(tooLong.dir, ".auto"))).message).toContain(
        'invalid timeout "13h"',
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("kills a config that never finishes loading once the config timeout passes", () =>
    Effect.gen(function* () {
      const hanging = yield* repoWithConfig(
        "auto.config.mjs",
        'await new Promise(() => setInterval(() => {}, 1000));\nexport default { runtime: "process", run: "echo" };\n',
      );
      const error = yield* Effect.flip(loadAutoConfig(hanging.dir, ".auto"));
      expect(error.message).toBe("could not load .auto/auto.config.mjs: timed out after 1s");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.succeed(
          ExecutorSettings,
          ExecutorSettings.of(testSettings("/tmp", { configTimeout: Duration.seconds(1) })),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    ),
  );
});

describe("runAutoConfig", () => {
  it.live(
    "loads a run's config once and keeps it, outside the workspace, for its resumed attempts",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-config-root-" });
        const repo = yield* repoWithConfig(
          "auto.config.mjs",
          'export default { runtime: "process", run: "echo one", timeout: "5m" };\n',
        );
        const first = "run_0000000000000000000000000a";
        const second = "run_0000000000000000000000000b";
        const load = (runId: string, attempt: number) =>
          runAutoConfig(claimedRun({ repo: repo.dir, runId, attempt }), repo.dir).pipe(
            Effect.provide(
              Layer.succeed(ExecutorSettings, ExecutorSettings.of(testSettings(root))),
            ),
          );

        expect(yield* load(first, 1)).toEqual({
          runtime: "process",
          run: "echo one",
          timeout: Duration.minutes(5),
        });
        // A workflow rewrote the config in its workspace: the run's later attempts never load it.
        yield* repo.write('export default { runtime: "process", run: "echo rewritten" };\n');
        expect((yield* load(first, 2)).run).toBe("echo one");
        expect(yield* fs.exists(`${root}/state/configs/${first}/auto.config.json`)).toBe(true);
        expect((yield* load(second, 1)).run).toBe("echo rewritten");
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
