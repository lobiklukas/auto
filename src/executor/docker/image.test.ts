import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import type { ContainerConfig } from "@auto/sdk";
import { Duration, Effect, FileSystem, Layer } from "effect";
import { ExecutorSettings } from "../settings.ts";
import { testSettings } from "../testing.ts";
import { BUILT_IMAGE_REPOSITORY, dockerContextHash, makeImageResolver } from "./image.ts";
import { dockerFailure, fakeDockerCli } from "./testing.ts";

const containerConfig = (
  source: { readonly image: string } | { readonly dockerfile: string },
): ContainerConfig => ({
  runtime: "container",
  run: "true",
  timeout: Duration.minutes(1),
  ...source,
});

/** A repo with `.auto/Dockerfile` beside a helper file, and a file outside the context. */
const dockerRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-image-" });
  yield* fs.makeDirectory(`${dir}/.auto/scripts`, { recursive: true });
  yield* fs.writeFileString(`${dir}/.auto/Dockerfile`, "FROM oven/bun:1.4.5\n");
  yield* fs.writeFileString(`${dir}/.auto/scripts/setup.sh`, "echo setup\n");
  yield* fs.writeFileString(`${dir}/README.md`, "outside the context\n");
  return dir;
});

/** A resolver over a fake docker that knows `present` images and records builds into it. */
const resolverWith = (present: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const images = new Set(present);
    const docker = yield* fakeDockerCli({
      answer: (args) => {
        const image = args.at(-1) ?? "";
        if (args[0] === "image" && args[1] === "inspect") {
          return images.has(image) ? Effect.succeed("sha256:1") : dockerFailure("No such image");
        }
        if (args[0] === "pull") images.add(image);
        return undefined;
      },
      stream: (args) => {
        images.add(args[args.indexOf("--tag") + 1] ?? "");
        return { _tag: "Exit", lines: [{ stream: "stderr", text: "#1 built\n" }], exitCode: 0 };
      },
    });
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "auto-image-root-" });
    const resolver = yield* makeImageResolver.pipe(
      Effect.provide(
        Layer.merge(docker.layer, Layer.succeed(ExecutorSettings, testSettings(root))),
      ),
    );
    return { resolver, calls: docker.calls };
  });

const commands = (calls: ReadonlyArray<{ readonly args: ReadonlyArray<string> }>, first: string) =>
  calls.filter((call) => call.args[0] === first).map((call) => call.args);

describe("dockerContextHash", () => {
  it.effect(
    "changes with any file of the context and with the Dockerfile's name, not with files outside",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const repo = yield* dockerRepo;
        const hash = yield* dockerContextHash(`${repo}/.auto`, "Dockerfile");
        expect(hash).toMatch(/^[0-9a-f]{32}$/);
        yield* fs.writeFileString(`${repo}/README.md`, "changed\n");
        expect(yield* dockerContextHash(`${repo}/.auto`, "Dockerfile")).toBe(hash);
        expect(yield* dockerContextHash(`${repo}/.auto`, "Other.Dockerfile")).not.toBe(hash);
        yield* fs.writeFileString(`${repo}/.auto/scripts/setup.sh`, "echo changed\n");
        expect(yield* dockerContextHash(`${repo}/.auto`, "Dockerfile")).not.toBe(hash);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "changes with a file's mode, and hashes a symlink as its target, never what it points at",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const repo = yield* dockerRepo;
        const hashOf = dockerContextHash(`${repo}/.auto`, "Dockerfile");
        const plain = yield* hashOf;
        yield* fs.chmod(`${repo}/.auto/scripts/setup.sh`, 0o755);
        const executable = yield* hashOf;
        expect(executable).not.toBe(plain);

        yield* fs.symlink(`${repo}/README.md`, `${repo}/.auto/outside`);
        yield* fs.symlink(repo, `${repo}/.auto/repo`);
        const linked = yield* hashOf;
        expect(linked).not.toBe(executable);
        yield* fs.writeFileString(`${repo}/README.md`, "changed\n");
        expect(yield* hashOf).toBe(linked);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("makeImageResolver", () => {
  it.effect("pulls an image only when the host lacks it", () =>
    Effect.gen(function* () {
      const missing = yield* resolverWith([]);
      const log: Array<string> = [];
      const resolve = missing.resolver.resolve({
        config: containerConfig({ image: "oven/bun:1.4.5" }),
        workdir: "/repo",
        log: (line) => Effect.sync(() => log.push(line)),
      });
      expect(yield* resolve).toBe("oven/bun:1.4.5");
      expect(yield* resolve).toBe("oven/bun:1.4.5");
      expect(commands(yield* missing.calls, "pull")).toEqual([
        ["pull", "--quiet", "oven/bun:1.4.5"],
      ]);
      expect(log).toEqual(["pulling oven/bun:1.4.5"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "builds a Dockerfile once per content hash, with its own directory as the context",
    () =>
      Effect.gen(function* () {
        const repo = yield* dockerRepo;
        const { resolver, calls } = yield* resolverWith([]);
        const log: Array<string> = [];
        const resolve = resolver.resolve({
          config: containerConfig({ dockerfile: ".auto/Dockerfile" }),
          workdir: repo,
          log: (line) => Effect.sync(() => log.push(line)),
        });
        const [first, second, third] = yield* Effect.all([resolve, resolve, resolve], {
          concurrency: "unbounded",
        });
        const tag = `${BUILT_IMAGE_REPOSITORY}:${yield* dockerContextHash(`${repo}/.auto`, "Dockerfile")}`;
        expect([first, second, third]).toEqual([tag, tag, tag]);
        expect(commands(yield* calls, "build")).toEqual([
          ["build", "--file", `${repo}/.auto/Dockerfile`, "--tag", tag, `${repo}/.auto`],
        ]);
        expect(log).toEqual([`building .auto/Dockerfile as ${tag}`, "#1 built"]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a Dockerfile outside the repository", () =>
    Effect.gen(function* () {
      const repo = yield* dockerRepo;
      const { resolver } = yield* resolverWith([]);
      const error = yield* resolver
        .resolve({
          config: containerConfig({ dockerfile: "../Dockerfile" }),
          workdir: repo,
          log: () => Effect.void,
        })
        .pipe(Effect.flip);
      expect(error.message).toBe("dockerfile ../Dockerfile is not a file inside the repository");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
