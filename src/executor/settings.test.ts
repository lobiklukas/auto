import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Duration, Effect, Exit, Layer, Option, Path } from "effect";
import {
  ExecutorSettings,
  executorSettingsLayer,
  type WorkerProcess,
  WorkerSettings,
  workerSettingsLayer,
} from "./settings.ts";

const worker: WorkerProcess = {
  hostname: "box",
  pid: 42,
  cwd: "/srv/auto",
  uid: 1000,
  gid: 100,
  env: { PATH: "/usr/bin", HOME: "/home/auto", AUTO_EXECUTOR_TOKEN: "t", UNSET: undefined },
};

/** Both settings of a worker, as one object. */
const settings = (env: Record<string, string>) =>
  Effect.gen(function* () {
    return { ...(yield* ExecutorSettings), ...(yield* WorkerSettings) };
  }).pipe(
    Effect.provide(
      Layer.merge(executorSettingsLayer(worker), workerSettingsLayer).pipe(
        Layer.provide(
          Layer.merge(Path.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
        ),
      ),
    ),
    Effect.exit,
  );

describe("executorSettingsLayer and workerSettingsLayer", () => {
  it.effect("defaults everything but AUTO_URL, and keeps AUTO_* settings out of the base env", () =>
    Effect.gen(function* () {
      const exit = yield* settings({ AUTO_URL: "http://auto.test" });
      if (!Exit.isSuccess(exit)) return expect.unreachable();
      expect(exit.value).toMatchObject({
        apiUrl: "http://auto.test",
        workerId: "box-42",
        slots: 2,
        stateRoot: "/srv/auto/.auto-state",
        mirrorsRoot: "/srv/auto/.auto-state/mirrors",
        containerUser: "1000:100",
        repoRoot: "/srv/auto",
        portRangeStart: 20_000,
        baseEnv: { PATH: "/usr/bin", HOME: "/home/auto" },
      });
      expect(Option.isNone(exit.value.executorToken)).toBe(true);
      expect(Duration.toMillis(exit.value.pollInterval)).toBe(1_000);
      expect(Duration.toMillis(exit.value.stateRetention)).toBe(7 * 24 * 3_600_000);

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

  it.effect(
    "reads AUTO_MIRRORS_DIR against the cwd and AUTO_STATE_RETENTION of at least a day",
    () =>
      Effect.gen(function* () {
        const read = (env: Record<string, string>) =>
          settings({ AUTO_URL: "http://auto.test", ...env }).pipe(
            Effect.map(
              Exit.map(({ mirrorsRoot, stateRetention }) => ({
                mirrorsRoot,
                retentionHours: Duration.toHours(stateRetention),
              })),
            ),
          );
        expect(
          yield* read({ AUTO_MIRRORS_DIR: "mirrors", AUTO_STATE_RETENTION: "36 hours" }),
        ).toEqual(Exit.succeed({ mirrorsRoot: "/srv/auto/mirrors", retentionHours: 36 }));
        expect(yield* read({ AUTO_STATE_ROOT: "/var/auto" })).toEqual(
          Exit.succeed({ mirrorsRoot: "/var/auto/mirrors", retentionHours: 168 }),
        );
        expect(yield* read({ AUTO_STATE_RETENTION: "1 day" })).toSatisfy(Exit.isSuccess);
        expect(yield* read({ AUTO_STATE_RETENTION: "23 hours" })).toSatisfy(Exit.isFailure);
        expect(yield* read({ AUTO_STATE_RETENTION: "soon" })).toSatisfy(Exit.isFailure);
      }),
  );

  it.effect(
    "runs containers as the worker's uid:gid, or as the image's user without POSIX ids",
    () =>
      Effect.gen(function* () {
        const exit = yield* settings({ AUTO_URL: "http://auto.test" });
        if (!Exit.isSuccess(exit)) return expect.unreachable();
        expect(exit.value.containerUser).toBe("1000:100");
        const noIds = yield* Effect.gen(function* () {
          return yield* ExecutorSettings;
        }).pipe(
          Effect.provide(
            executorSettingsLayer({ ...worker, uid: undefined, gid: undefined }).pipe(
              Layer.provide(
                Layer.merge(
                  Path.layer,
                  ConfigProvider.layer(ConfigProvider.fromEnv({ env: { AUTO_URL: "http://a" } })),
                ),
              ),
            ),
          ),
        );
        expect(noIds.containerUser).toBeNull();
      }),
  );
});
