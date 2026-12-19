import { describe, expect, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { TestClock } from "effect/testing";
import type { AutomationInput } from "../domain/Automation.ts";
import { Automations } from "./automations.ts";
import { RunQueue } from "./runQueue.ts";
import { Runs } from "./runs.ts";
import { Secrets } from "./secrets.ts";
import { RunLogStore, SecretStore } from "./stores.ts";
import { testCore } from "./testing.ts";

const LEASE_MS = 30_000;

const automation = (input: Partial<AutomationInput> = {}) =>
  Effect.gen(function* () {
    const automations = yield* Automations;
    return yield* automations.create({ name: "a", repo: "examples/hello-auto", ...input });
  });

const enqueue = (input: Parameters<typeof automation>[0] = {}, count = 1) =>
  Effect.gen(function* () {
    const created = yield* automation(input);
    const runs = yield* Runs;
    const queued = [];
    for (let index = 0; index < count; index += 1) {
      queued.push(
        (yield* runs.enqueue({
          automation: created,
          event: { index },
          dedupeKey: null,
          deliveryId: null,
        })).run,
      );
      yield* TestClock.adjust(1);
    }
    return { automation: created, runs: queued };
  });

const claim = (workerId: string, slots: number) =>
  Effect.flatMap(RunQueue, (queue) => queue.claim({ workerId, slots }));

describe("RunQueue", () => {
  it.effect("requeues a run whose lease expired and resumes it as the next attempt", () =>
    Effect.gen(function* () {
      const { runs } = yield* enqueue({ maxAttempts: 2 });
      const runId = runs[0]?.id;
      if (runId === undefined) return expect.unreachable();
      const [lost] = yield* claim("w1", 1);
      expect(lost?.run.attempt).toBe(1);

      yield* TestClock.adjust(LEASE_MS + 1);
      const [resumed] = yield* claim("w2", 1);
      expect(resumed?.run).toMatchObject({ id: runId, attempt: 2, workerId: "w2" });
      expect(resumed?.resume).toBe(true);
      expect(resumed?.run.startedAt).toBe(lost?.run.startedAt);

      // The worker writes the resume line; the server writes none.
      expect(yield* (yield* RunLogStore).lastSeq(runId)).toBe(0);

      const queue = yield* RunQueue;
      expect(
        (yield* Effect.flip(queue.heartbeat(runId, { workerId: "w1", attempt: 1 })))._tag,
      ).toBe("LeaseLost");
      const lostLine = queue.appendLogs(runId, { workerId: "w1", attempt: 1 }, [
        { stream: "stdout", text: "late\n" },
      ]);
      expect((yield* Effect.flip(lostLine))._tag).toBe("LeaseLost");

      yield* TestClock.adjust(LEASE_MS + 1);
      const expired = yield* queue.expireLeases();
      expect(expired.interrupted.map((run) => run.id)).toEqual([runId]);
      const interrupted = yield* (yield* Runs).get(runId);
      expect(interrupted.status).toBe("interrupted");
      expect(interrupted.error).toBe("worker lost after 2 of 2 attempts");
      expect(interrupted.finishedAt).not.toBeNull();
    }).pipe(Effect.provide(testCore({ leaseMs: LEASE_MS }))),
  );

  it.effect("heartbeats extend the lease and report a requested cancel", () =>
    Effect.gen(function* () {
      const { runs } = yield* enqueue();
      const runId = runs[0]?.id;
      if (runId === undefined) return expect.unreachable();
      yield* claim("w1", 1);
      const queue = yield* RunQueue;

      yield* TestClock.adjust(LEASE_MS / 2);
      const beat = yield* queue.heartbeat(runId, { workerId: "w1", attempt: 1 });
      expect(beat.cancelRequested).toBe(false);
      yield* TestClock.adjust(LEASE_MS / 2 + 1);
      expect((yield* queue.expireLeases()).requeued).toEqual([]);

      const runsService = yield* Runs;
      const cancelling = yield* runsService.cancel(runId);
      expect(cancelling.status).toBe("running");
      expect(cancelling.cancelRequested).toBe(true);
      expect((yield* queue.heartbeat(runId, { workerId: "w1", attempt: 1 })).cancelRequested).toBe(
        true,
      );

      const wrong = yield* Effect.flip(queue.heartbeat(runId, { workerId: "w2", attempt: 1 }));
      expect(wrong._tag).toBe("LeaseLost");

      const finished = yield* queue.finish(runId, {
        workerId: "w1",
        attempt: 1,
        status: "cancelled",
        exitCode: null,
        error: null,
        result: { stopped: true },
      });
      expect(finished.status).toBe("cancelled");
      expect(finished.result).toEqual({ stopped: true });
      const again = yield* Effect.flip(
        queue.finish(runId, {
          workerId: "w1",
          attempt: 1,
          status: "failed",
          exitCode: 1,
          error: "x",
          result: null,
        }),
      );
      expect(again._tag).toBe("LeaseLost");
    }).pipe(Effect.provide(testCore({ leaseMs: LEASE_MS }))),
  );

  it.effect("cancels a queued run at once and settles a cancelled run whose worker is lost", () =>
    Effect.gen(function* () {
      const { runs } = yield* enqueue({ concurrency: 2 }, 2);
      const [queuedId, runningId] = [runs[1]?.id, runs[0]?.id];
      if (queuedId === undefined || runningId === undefined) return expect.unreachable();
      yield* claim("w1", 1);
      const runsService = yield* Runs;

      const cancelled = yield* runsService.cancel(queuedId);
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.finishedAt).not.toBeNull();
      expect(yield* claim("w1", 5)).toEqual([]);

      yield* runsService.cancel(runningId);
      yield* TestClock.adjust(LEASE_MS + 1);
      const expired = yield* (yield* RunQueue).expireLeases();
      expect(expired.cancelled.map((run) => run.id)).toEqual([runningId]);
      expect((yield* runsService.get(runningId)).status).toBe("cancelled");
      expect((yield* runsService.cancel(runningId)).status).toBe("cancelled");
    }).pipe(Effect.provide(testCore({ leaseMs: LEASE_MS }))),
  );

  it.effect("appends logs in order and pages them until the run is done", () =>
    Effect.gen(function* () {
      const { runs } = yield* enqueue();
      const runId = runs[0]?.id;
      if (runId === undefined) return expect.unreachable();
      yield* claim("w1", 1);
      const queue = yield* RunQueue;
      const runsService = yield* Runs;

      const first = yield* queue.appendLogs(runId, { workerId: "w1", attempt: 1 }, [
        { stream: "stdout", text: "one\n" },
        { stream: "stderr", text: "two\n" },
      ]);
      expect(first.lastSeq).toBe(2);
      expect(
        (yield* queue.appendLogs(runId, { workerId: "w1", attempt: 1 }, [
          { stream: "stdout", text: "three\n" },
        ])).lastSeq,
      ).toBe(3);
      expect(
        (yield* Effect.flip(queue.appendLogs(runId, { workerId: "w2", attempt: 1 }, [])))._tag,
      ).toBe("LeaseLost");

      const page = yield* runsService.logs(runId, { after: 1, limit: 1 });
      expect(page.chunks.map((chunk) => [chunk.seq, chunk.stream, chunk.text])).toEqual([
        [2, "stderr", "two\n"],
      ]);
      expect(page).toMatchObject({ lastSeq: 3, done: false });

      yield* queue.finish(runId, {
        workerId: "w1",
        attempt: 1,
        status: "succeeded",
        exitCode: 0,
        error: null,
        result: null,
      });
      expect((yield* runsService.logs(runId, { after: 1, limit: 1 })).done).toBe(false);
      expect((yield* runsService.logs(runId, { after: 1 })).done).toBe(true);
      expect((yield* runsService.logs(runId, { after: 3 })).done).toBe(true);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("hands the claimed run its decrypted secrets", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      yield* secrets.create({ name: "GH_TOKEN", value: Redacted.make("ghp_secret_value") });
      const bound = yield* enqueue({ secrets: [{ secret: "GH_TOKEN", env: "GITHUB_TOKEN" }] });
      expect(yield* claim("w1", 0)).toEqual([]);

      const [claimed] = yield* claim("w1", 1);
      expect(claimed).toMatchObject({
        run: { status: "running", attempt: 1, workerId: "w1" },
        automation: bound.automation,
        resume: false,
        leaseMs: LEASE_MS,
      });
      expect(claimed?.secrets.map((secret) => [secret.env, Redacted.value(secret.value)])).toEqual([
        ["GITHUB_TOKEN", "ghp_secret_value"],
      ]);
      const listed = yield* secrets.list();
      expect(listed[0]?.lastUsedAt).not.toBeNull();
      expect(listed[0]?.usedBy).toEqual([bound.automation.id]);
    }).pipe(Effect.provide(testCore({ leaseMs: LEASE_MS }))),
  );

  it.effect("fails a claimed run whose bound secret no longer exists", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const secret = yield* secrets.create({
        name: "GH_TOKEN",
        value: Redacted.make("ghp_secret_value"),
      });
      const { runs } = yield* enqueue({ secrets: [{ secret: "GH_TOKEN" }] });
      // Bypasses the SecretInUse check, as a concurrent delete could.
      yield* (yield* SecretStore).remove(secret.id);

      expect(yield* claim("w1", 1)).toEqual([]);
      const runId = runs[0]?.id;
      if (runId === undefined) return expect.unreachable();
      const runsService = yield* Runs;
      const run = yield* runsService.get(runId);
      expect(run.status).toBe("failed");
      expect(run.error).toBe("secret no longer exists: GH_TOKEN");
      // A reason the server decides goes in the run's error only.
      const page = yield* runsService.logs(runId, {});
      expect(page.chunks).toEqual([]);
      expect(page.done).toBe(true);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("fails only the claimed run that cannot be prepared; the others start", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const secret = yield* secrets.create({
        name: "GH_TOKEN",
        value: Redacted.make("ghp_secret_value"),
      });
      const broken = yield* enqueue({ secrets: [{ secret: "GH_TOKEN" }] });
      const healthy = yield* enqueue();
      // A ciphertext that no longer decrypts makes preparing that run fail.
      const store = yield* SecretStore;
      const stored = yield* store.get(secret.id);
      if (stored === undefined) return expect.unreachable();
      yield* store.update({ ...stored, ciphertext: "AAAA" });

      const claimed = yield* claim("w1", 5);
      expect(claimed.map((entry) => entry.run.id)).toEqual([healthy.runs[0]?.id]);
      const brokenId = broken.runs[0]?.id;
      if (brokenId === undefined) return expect.unreachable();
      const failed = yield* (yield* Runs).get(brokenId);
      expect(failed.status).toBe("failed");
      expect(failed.error).toMatch(/^could not prepare the run: secret GH_TOKEN: /);
    }).pipe(Effect.provide(testCore())),
  );
});
