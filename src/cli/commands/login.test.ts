import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { ExitCode } from "../failures.ts";
import {
  cliTestLayer,
  ErrorOutput,
  jsonOf,
  runAuto,
  TEST_SERVER_URL,
  tempDirectory,
} from "../testing.ts";

const LoginOutput = Schema.Struct({
  profile: Schema.String,
  url: Schema.String,
  configFile: Schema.String,
});

/** The env of a shell with a home directory and no AUTO_URL. */
const homeEnv = tempDirectory("auto-home-").pipe(
  Effect.map((home) => ({ HOME: home, AUTO_URL: "" })),
);

describe("auto login", () => {
  it.effect(
    "checks the token, saves the profile (0600, others kept) and later commands use it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const env = yield* homeEnv;
        const args = ["login", "--url", TEST_SERVER_URL];

        const configFile = path.join(env.HOME, ".config", "auto", "config.json");
        const refused = yield* runAuto([...args, "--token", "wrong"], { env });
        assert.strictEqual(refused.exitCode, ExitCode.unauthorized);
        assert.isFalse(yield* fs.exists(configFile));
        yield* fs.makeDirectory(path.dirname(configFile), { recursive: true });
        yield* fs.writeFileString(configFile, '{"profiles":{"old":{"url":"http://old"}}}', {
          mode: 0o644,
        });

        const saved = jsonOf(
          LoginOutput,
          yield* runAuto([...args, "--token", "admin", "--profile", "ci"], { env }),
        );
        assert.strictEqual(saved.configFile, configFile);
        assert.strictEqual((yield* fs.stat(configFile)).mode & 0o777, 0o600);
        assert.include(yield* fs.readFileString(configFile), "http://old");
        assert.deepStrictEqual(yield* fs.readDirectory(path.dirname(configFile)), ["config.json"]);

        const fromProfile = yield* runAuto(["--profile", "ci", "secrets", "list"], {
          env: { ...env, AUTO_PROFILE: "default" },
        });
        assert.strictEqual(fromProfile.exitCode, ExitCode.ok);
        const other = yield* runAuto(["secrets", "list"], { env });
        assert.strictEqual(other.exitCode, ExitCode.unauthorized);
        assert.strictEqual(jsonOf(ErrorOutput, other, "stderr").code, "NotLoggedIn");
      }).pipe(Effect.provide(cliTestLayer({ admin: "admin" }))),
  );

  it.effect("reads the token from stdin with --token -, else from AUTO_TOKEN", () =>
    Effect.gen(function* () {
      const env = yield* homeEnv;
      const args = ["login", "--url", TEST_SERVER_URL];

      const piped = yield* runAuto([...args, "--token", "-"], { env, stdin: "admin\n" });
      assert.strictEqual(piped.exitCode, ExitCode.ok);
      assert.notInclude(piped.stdout + piped.stderr, "admin\n");
      assert.strictEqual((yield* runAuto(["runs", "list"], { env })).exitCode, ExitCode.ok);

      const fromEnv = yield* runAuto([...args, "--profile", "ci"], {
        env: { ...env, AUTO_TOKEN: "admin" },
      });
      assert.strictEqual(fromEnv.exitCode, ExitCode.ok);
      const none = yield* runAuto([...args, "--profile", "none"], { env });
      assert.strictEqual(none.exitCode, ExitCode.unauthorized);
    }).pipe(Effect.provide(cliTestLayer({ admin: "admin" }))),
  );
});
