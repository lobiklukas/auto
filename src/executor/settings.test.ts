import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Duration, Effect, Exit, Layer, Option, Path } from "effect";
import { ExecutorSettings, executorSettingsLayer, type WorkerProcess } from "./settings.ts";

const worker: WorkerProcess = {
  hostname: "box",
  pid: 42,
  tmpdir: "/tmp",
  cwd: "/srv/auto",
  env: { PATH: "/usr/bin", HOME: "/home/auto", AUTO_EXECUTOR_TOKEN: "t", UNSET: undefined },
};

const settings = (env: Record<string, string>) =>
  Effect.gen(function* () {
    return yield* ExecutorSettings;
  }).pipe(
    Effect.provide(
      executorSettingsLayer(worker).pipe(
        Layer.provide(
          Layer.merge(Path.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
        ),
      ),
    ),
    Effect.exit,
  );

describe("executorSettingsLayer", () => {
  it.effect("defaults everything but AUTO_URL, and keeps AUTO_* settings out of the base env", () =>
    Effect.gen(function* () {
      const exit = yield* settings({ AUTO_URL: "http://auto.test" });
      if (!Exit.isSuccess(exit)) return expect.unreachable();
      expect(exit.value).toMatchObject({
        apiUrl: "http://auto.test",
        workerId: "box-42",
        slots: 2,
        stateRoot: "/srv/auto/.auto-state",
        workRoot: "/tmp/auto-work",
        repoRoot: "/srv/auto",
        portRangeStart: 20_000,
        baseEnv: { PATH: "/usr/bin", HOME: "/home/auto" },
      });
      expect(Option.isNone(exit.value.executorToken)).toBe(true);
      expect(Duration.toMillis(exit.value.pollInterval)).toBe(1_000);

      expect(yield* settings({})).toSatisfy(Exit.isFailure);
    }),
  );

  it.effect("reads AUTO_WORKER_SLOTS within 1..64 and AUTO_PORT_RANGE_START within 1..59136", () =>
    Effect.gen(function* () {
      const read = (env: Record<string, string>) =>
        settings({ AUTO_URL: "http://auto.test", ...env }).pipe(
          Effect.map(Exit.map(({ slots, portRangeStart }) => ({ slots, portRangeStart }))),
        );
      expect(yield* read({ AUTO_WORKER_SLOTS: "64", AUTO_PORT_RANGE_START: "59136" })).toEqual(
        Exit.succeed({ slots: 64, portRangeStart: 59_136 }),
      );
      expect(yield* read({ AUTO_WORKER_SLOTS: "1", AUTO_PORT_RANGE_START: "1" })).toEqual(
        Exit.succeed({ slots: 1, portRangeStart: 1 }),
      );
      for (const bad of [
        { AUTO_WORKER_SLOTS: "0" },
        { AUTO_WORKER_SLOTS: "65" },
        { AUTO_WORKER_SLOTS: "1.5" },
        { AUTO_PORT_RANGE_START: "0" },
        { AUTO_PORT_RANGE_START: "59137" },
      ]) {
        expect(yield* read(bad)).toSatisfy(Exit.isFailure);
      }
    }),
  );
});
