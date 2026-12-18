import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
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
  it.effect("claims FIFO, never past an automation's concurrency", () =>
    Effect.gen(function* () {
      const one = yield* enqueue({ concurrency: 1 }, 3);
      const two = yield* enqueue({ concurrency: 2 }, 3);

      const first = yield* claim("w1", 10);
      expect(first.map((claimed) => claimed.run.id)).toEqual([
        one.runs[0]?.id,
        two.runs[0]?.id,
        two.runs[1]?.id,
      ]);
      expect(first.every((claimed) => claimed.run.status === "running")).toBe(true);
      expect(first.every((claimed) => claimed.run.attempt === 1 && !claimed.resume)).toBe(true);
      expect(yield* claim("w1", 10)).toEqual([]);

      const queue = yield* RunQueue;
      const done = first[0];
      if (done === undefined) return expect.unreachable();
      yield* queue.finish(done.run.id, {
        workerId: "w1",
        status: "succeeded",
        exitCode: 0,
        error: null,
      });
      const next = yield* claim("w1", 10);
      expect(next.map((claimed) => claimed.run.id)).toEqual([one.runs[1]?.id]);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("claims at most the requested slots, oldest first", () =>
    Effect.gen(function* () {
      const queued = yield* enqueue({ concurrency: 5 }, 3);
      const claimed = yield* claim("w1", 2);
      expect(claimed.map((entry) => entry.run.id)).toEqual([
        queued.runs[0]?.id,
        queued.runs[1]?.id,
      ]);
      expect(yield* claim("w1", 0)).toEqual([]);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("never hands the same run to two concurrent claims", () =>
    Effect.gen(function* () {
      yield* enqueue({ concurrency: 32 }, 6);
      const [a, b] = yield* Effect.all([claim("w1", 4), claim("w2", 4)], {
        concurrency: "unbounded",
      });
      const ids = [...a, ...b].map((entry) => entry.run.id);
      expect(ids).toHaveLength(6);
      expect(new Set(ids).size).toBe(6);
    }).pipe(Effect.provide(testCore())),
  );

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

      const lines = yield* (yield* RunLogStore).list(runId, { after: 0, limit: 10 });
      expect(lines.map((chunk) => chunk.text)).toEqual([
        "worker lost; requeued to resume (attempt 2 of 2)\n",
        "attempt 2 of 2: resuming\n",
      ]);

      const queue = yield* RunQueue;
      expect((yield* Effect.flip(queue.heartbeat(runId, "w1")))._tag).toBe("LeaseLost");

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
      const beat = yield* queue.heartbeat(runId, "w1");
      expect(beat.cancelRequested).toBe(false);
      yield* TestClock.adjust(LEASE_MS / 2 + 1);
      expect((yield* queue.expireLeases()).requeued).toEqual([]);

      const runsService = yield* Runs;
      const cancelling = yield* runsService.cancel(runId);
      expect(cancelling.status).toBe("running");
      expect(cancelling.cancelRequested).toBe(true);
      expect((yield* queue.heartbeat(runId, "w1")).cancelRequested).toBe(true);

      const wrong = yield* Effect.flip(queue.heartbeat(runId, "w2"));
      expect(wrong._tag).toBe("LeaseLost");

      const finished = yield* queue.finish(runId, {
        workerId: "w1",
        status: "cancelled",
        exitCode: null,
        error: null,
      });
      expect(finished.status).toBe("cancelled");
      const again = yield* Effect.flip(
        queue.finish(runId, { workerId: "w1", status: "failed", exitCode: 1, error: "x" }),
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

      const first = yield* queue.appendLogs(runId, "w1", [
        { stream: "stdout", text: "one\n" },
        { stream: "stderr", text: "two\n" },
      ]);
      expect(first.lastSeq).toBe(2);
      expect(
        (yield* queue.appendLogs(runId, "w1", [{ stream: "stdout", text: "three\n" }])).lastSeq,
      ).toBe(3);
      expect((yield* Effect.flip(queue.appendLogs(runId, "w2", [])))._tag).toBe("LeaseLost");

      const page = yield* runsService.logs(runId, { after: 1, limit: 1 });
      expect(page.chunks.map((chunk) => [chunk.seq, chunk.stream, chunk.text])).toEqual([
        [2, "stderr", "two\n"],
      ]);
      expect(page).toMatchObject({ lastSeq: 3, done: false });

      yield* queue.finish(runId, { workerId: "w1", status: "succeeded", exitCode: 0, error: null });
      expect((yield* runsService.logs(runId, { after: 1, limit: 1 })).done).toBe(false);
      expect((yield* runsService.logs(runId, { after: 1 })).done).toBe(true);
      expect((yield* runsService.logs(runId, { after: 3 })).done).toBe(true);
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("hands the claimed run its decrypted secrets", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      yield* secrets.create({ name: "GH_TOKEN", value: "ghp_secret_value" });
      const bound = yield* enqueue({ secrets: [{ secret: "GH_TOKEN", env: "GITHUB_TOKEN" }] });

      const [claimed] = yield* claim("w1", 1);
      expect(claimed?.secrets).toEqual([{ env: "GITHUB_TOKEN", value: "ghp_secret_value" }]);
      expect(claimed?.leaseMs).toBe(LEASE_MS);
      const listed = yield* secrets.list();
      expect(listed[0]?.lastUsedAt).not.toBeNull();
      expect(listed[0]?.usedBy).toEqual([bound.automation.id]);
    }).pipe(Effect.provide(testCore({ leaseMs: LEASE_MS }))),
  );

  it.effect("fails a claimed run whose bound secret no longer exists", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const secret = yield* secrets.create({ name: "GH_TOKEN", value: "ghp_secret_value" });
      const { runs } = yield* enqueue({ secrets: [{ secret: "GH_TOKEN" }] });
      // Bypasses the SecretInUse check, as a concurrent delete could.
      yield* (yield* SecretStore).remove(secret.id);

      expect(yield* claim("w1", 1)).toEqual([]);
      const runId = runs[0]?.id;
      if (runId === undefined) return expect.unreachable();
      const run = yield* (yield* Runs).get(runId);
      expect(run.status).toBe("failed");
      expect(run.error).toBe("secret no longer exists: GH_TOKEN");
    }).pipe(Effect.provide(testCore())),
  );

  it.effect("fails only the claimed run that cannot be prepared; the others start", () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const secret = yield* secrets.create({ name: "GH_TOKEN", value: "ghp_secret_value" });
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

  it.effect("cancels a run queued for an automation deleted meanwhile, before claiming", () =>
    Effect.gen(function* () {
      const { automation: deleted } = yield* enqueue();
      yield* (yield* Automations).remove(deleted.id);
      // A hook that loaded the automation before the delete queues its run afterwards.
      const late = yield* (yield* Runs).enqueue({
        automation: deleted,
        event: {},
        dedupeKey: null,
        deliveryId: null,
      });
      expect(late.run.status).toBe("queued");

      expect(yield* claim("w1", 5)).toEqual([]);
      const settled = yield* (yield* Runs).get(late.run.id);
      expect(settled.status).toBe("cancelled");
      expect(settled.finishedAt).not.toBeNull();
    }).pipe(Effect.provide(testCore())),
  );
});
