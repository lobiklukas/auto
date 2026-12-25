/**
 * Test support: the core services over memory stores and a fixed-key cipher,
 * and the RunStore contract suite every store adapter runs.
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import * as Base64 from "effect/encoding/Base64";
import type { Automation } from "../domain/Automation.ts";
import { MAX_LOG_CHUNKS_PER_REQUEST, MAX_SPANS_PER_REQUEST } from "../domain/Executor.ts";
import { AutomationId, InvitationId, NotificationId, RunId, SecretId } from "../domain/Ids.ts";
import type { Notification } from "../domain/Notification.ts";
import type { Run } from "../domain/Run.ts";
import type { Span } from "../domain/Span.ts";
import type { Invitation } from "../domain/Team.ts";
import { coreLive } from "./app.ts";
import { memoryInfrastructure } from "./memory/index.ts";
import type { NotificationSender } from "./notificationSender.ts";
import { webCryptoSecretCipher } from "./secretCipher.ts";
import type { SentryApi } from "./sentryApi.ts";
import {
  AutomationStore,
  LOST_AFTER_DELETE,
  LOST_WHILE_CANCELLING,
  NotificationStore,
  RunLogStore,
  RunSpanStore,
  RunStore,
  ScheduleStore,
  SecretStore,
  type Stores,
  TeamStore,
} from "./stores.ts";

export const TEST_SECRET_KEY = Base64.encode(new Uint8Array(32).fill(7));

/** Core services plus the stores, so tests can look underneath them. */
export const testCore = (
  options: {
    readonly leaseMs?: number;
    readonly sentryApi?: Layer.Layer<SentryApi>;
    readonly notificationSender?: Layer.Layer<NotificationSender>;
  } = {},
) =>
  coreLive.pipe(
    Layer.provideMerge(
      memoryInfrastructure({
        ...options,
        cipher: webCryptoSecretCipher(Redacted.make(TEST_SECRET_KEY)).pipe(Layer.orDie),
      }),
    ),
  );

const at = (second: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

const idBody = (n: number): string => String(n).padStart(26, "0");

const testAutomation = (n: number, overrides: Partial<Automation> = {}): Automation => ({
  id: AutomationId.make(`aut_${idBody(n)}`),
  name: `automation ${n}`,
  repo: "examples/hello-auto",
  ref: null,
  autoDir: ".auto",
  env: [],
  secrets: [],
  trigger: { kind: "http" },
  notify: null,
  concurrency: 1,
  maxAttempts: 3,
  dedupe: "active",
  enabled: true,
  createdAt: at(0),
  updatedAt: at(0),
  ...overrides,
});

const testSpan = (name: string, text = ""): Span => ({
  traceId: "trace",
  spanId: `id of ${name}`,
  parentSpanId: null,
  name,
  kind: "internal",
  startMs: 1_767_225_600_000.125,
  durationMs: 0.25,
  status: "error",
  statusMessage: "boom",
  attributes: { text, count: 2, list: [true, null] },
  events: [{ name: "log", timeMs: 1_767_225_600_000.25, attributes: { level: "info" } }],
});

const testRun = (
  n: number,
  automation: Automation,
  queuedSecond: number,
  overrides: Partial<Run> = {},
): Run => ({
  id: RunId.make(`run_${idBody(n)}`),
  automationId: automation.id,
  deliveryId: null,
  status: "queued",
  event: { n },
  dedupeKey: null,
  attempt: 0,
  maxAttempts: automation.maxAttempts,
  cancelRequested: false,
  workerId: null,
  leaseExpiresAt: null,
  exitCode: null,
  error: null,
  result: null,
  queuedAt: at(queuedSecond),
  startedAt: null,
  finishedAt: null,
  ...overrides,
});

const ids = (runs: ReadonlyArray<Run>): ReadonlyArray<string> => runs.map((run) => run.id);

const testNotification = (
  n: number,
  automation: Automation,
  runId: RunId,
  second: number,
  overrides: Partial<Notification> = {},
): Notification => ({
  id: NotificationId.make(`ntf_${idBody(n)}`),
  automationId: automation.id,
  runId,
  secret: "SLACK_WEBHOOK",
  status: "sent",
  reason: null,
  attemptedAt: at(second),
  ...overrides,
});

/**
 * The behavior every store adapter must have (the queue: runs, with the
 * automation and log operations that touch them; and the record updates), run
 * against fresh stores per case: the memory adapters, and the D1 adapters' SQL
 * over SQLite.
 */
export const storeContract = (name: string, stores: Layer.Layer<Stores>): void => {
  const seed = (automations: ReadonlyArray<Automation>, runs: ReadonlyArray<Run>) =>
    Effect.gen(function* () {
      const automationStore = yield* AutomationStore;
      const runStore = yield* RunStore;
      yield* Effect.forEach(automations, (automation) => automationStore.insert(automation));
      yield* Effect.forEach(runs, (run) => runStore.enqueue(run, []));
      return runStore;
    });

  const claimRows = (workerId: string, slots: number, nowSecond: number, leaseSeconds = 60) =>
    Effect.flatMap(RunStore, (store) =>
      store.claim({
        workerId,
        slots,
        now: at(nowSecond),
        leaseExpiresAt: at(nowSecond + leaseSeconds),
      }),
    );
  const claim = (workerId: string, slots: number, nowSecond: number) =>
    claimRows(workerId, slots, nowSecond).pipe(Effect.map((rows) => rows.map((row) => row.run)));

  describe(`${name} RunStore contract`, () => {
    it.effect("enqueue inserts, or returns the oldest run with the key in a dedupe status", () =>
      Effect.gen(function* () {
        const a = testAutomation(1);
        const b = testAutomation(2);
        const store = yield* seed([a, b], []);
        const active = ["queued", "running"] as const;
        const first = testRun(1, a, 1, { dedupeKey: "k" });
        expect(yield* store.enqueue(first, active)).toEqual({ run: first, duplicate: false });
        yield* store.enqueue(testRun(2, a, 2, { dedupeKey: "k" }), []);

        const again = testRun(3, a, 3, { dedupeKey: "k" });
        expect(yield* store.enqueue(again, active)).toEqual({ run: first, duplicate: true });
        expect(yield* store.get(again.id)).toBeUndefined();

        for (const [run, statuses] of [
          [testRun(4, a, 4, { dedupeKey: "k" }), ["succeeded"]],
          [testRun(5, a, 5), active],
          [testRun(6, b, 6, { dedupeKey: "k" }), active],
        ] as const) {
          expect(yield* store.enqueue(run, statuses)).toEqual({ run, duplicate: false });
          expect(yield* store.get(run.id)).toEqual(run);
        }
      }).pipe(Effect.provide(stores)),
    );

    it.effect("claims FIFO, never past an automation's concurrency", () =>
      Effect.gen(function* () {
        const one = testAutomation(1, { concurrency: 1 });
        const two = testAutomation(2, { concurrency: 2 });
        const runs = [
          testRun(1, one, 1),
          testRun(2, two, 2),
          testRun(3, one, 3),
          testRun(4, two, 4),
          testRun(5, two, 5),
        ];
        const store = yield* seed([one, two], runs);

        const rows = yield* claimRows("w1", 10, 10);
        expect(rows.map((row) => row.automation)).toEqual([one, two, two]);
        const claimed = rows.map((row) => row.run);
        expect(ids(claimed)).toEqual(ids([runs[0], runs[1], runs[3]].flatMap((run) => run ?? [])));
        for (const run of claimed) {
          expect(run).toMatchObject({
            status: "running",
            attempt: 1,
            workerId: "w1",
            leaseExpiresAt: at(70),
            startedAt: at(10),
          });
          expect(yield* store.get(run.id)).toEqual(run);
        }
        expect(yield* claim("w2", 10, 11)).toEqual([]);

        const done = runs[0];
        if (done === undefined) return expect.unreachable();
        yield* store.finish({
          id: done.id,
          workerId: "w1",
          attempt: 1,
          status: "succeeded",
          exitCode: 0,
          error: null,
          result: null,
          finishedAt: at(12),
        });
        expect(ids(yield* claim("w2", 10, 13))).toEqual([runs[2]?.id]);
      }).pipe(Effect.provide(stores)),
    );

    it.effect("claims at most the requested slots, ordering runs queued together by id", () =>
      Effect.gen(function* () {
        const automation = testAutomation(1, { concurrency: 5 });
        const runs = [
          testRun(3, automation, 1),
          testRun(2, automation, 1),
          testRun(1, automation, 2),
        ];
        yield* seed([automation], runs);
        expect(ids(yield* claim("w1", 2, 10))).toEqual([runs[1]?.id, runs[0]?.id]);
        expect(ids(yield* claim("w1", 5, 10))).toEqual([runs[2]?.id]);
      }).pipe(Effect.provide(stores)),
    );

    it.effect("never hands the same run to two concurrent claims", () =>
      Effect.gen(function* () {
        const automation = testAutomation(1, { concurrency: 32 });
        yield* seed(
          [automation],
          Array.from({ length: 6 }, (_, index) => testRun(index + 1, automation, index)),
        );
        const [a, b] = yield* Effect.all([claim("w1", 4, 10), claim("w2", 4, 10)], {
          concurrency: "unbounded",
        });
        const claimed = [...ids(a), ...ids(b)];
        expect(claimed).toHaveLength(6);
        expect(new Set(claimed).size).toBe(6);
      }).pipe(Effect.provide(stores)),
    );

    it.effect("enqueue needs the automation; removing one cancels its queued runs", () =>
      Effect.gen(function* () {
        const kept = testAutomation(1);
        const removed = testAutomation(2, { concurrency: 2 });
        const running = testRun(1, removed, 1);
        const queued = testRun(2, removed, 2);
        const other = testRun(3, kept, 3);
        const store = yield* seed([kept, removed], [running, queued, other]);
        expect(ids(yield* claim("w1", 1, 10))).toEqual([running.id]);
        const automations = yield* AutomationStore;
        const schedules = yield* ScheduleStore;
        expect(yield* schedules.claimSlot({ automationId: removed.id, slot: at(5) })).toBe(true);

        expect(yield* automations.remove({ id: removed.id, finishedAt: at(11) })).toBe(true);
        expect(yield* automations.get(removed.id)).toBeUndefined();
        expect(yield* schedules.get(removed.id)).toBeUndefined();
        expect(yield* store.get(queued.id)).toEqual({
          ...queued,
          status: "cancelled",
          cancelRequested: true,
          finishedAt: at(11),
        });
        expect((yield* store.get(running.id))?.status).toBe("running");
        expect((yield* store.get(other.id))?.status).toBe("queued");
        expect(yield* automations.remove({ id: removed.id, finishedAt: at(12) })).toBe(false);

        const late = testRun(4, removed, 12);
        expect(yield* store.enqueue(late, [])).toBeUndefined();
        expect(yield* store.enqueue({ ...late, dedupeKey: "k" }, ["queued"])).toBeUndefined();
        expect(yield* store.get(late.id)).toBeUndefined();
      }).pipe(Effect.provide(stores)),
    );

    it.effect("heartbeat and finish act only on the worker's own running run", () =>
      Effect.gen(function* () {
        const automation = testAutomation(1);
        const run = testRun(1, automation, 1);
        const store = yield* seed([automation], [run]);
        yield* claim("w1", 1, 10);
        const lease = { id: run.id, attempt: 1, leaseExpiresAt: at(100) };

        expect(yield* store.heartbeat({ ...lease, workerId: "w2" })).toBeUndefined();
        expect(yield* store.heartbeat({ ...lease, workerId: "w1" })).toMatchObject({
          status: "running",
          leaseExpiresAt: at(100),
        });
        const finish = {
          id: run.id,
          attempt: 1,
          status: "failed",
          exitCode: 2,
          error: "boom",
          result: { ok: false, details: ["a", 2] },
          finishedAt: at(20),
        } as const;
        expect(yield* store.finish({ ...finish, workerId: "w2" })).toBeUndefined();
        const finished = yield* store.finish({ ...finish, workerId: "w1" });
        expect(finished).toMatchObject({
          status: "failed",
          exitCode: 2,
          error: "boom",
          result: { ok: false, details: ["a", 2] },
          finishedAt: at(20),
          leaseExpiresAt: null,
        });
        expect(yield* store.get(run.id)).toEqual(finished);
        expect(yield* store.heartbeat({ ...lease, workerId: "w1" })).toBeUndefined();
        expect(yield* store.finish({ ...finish, workerId: "w1" })).toBeUndefined();
      }).pipe(Effect.provide(stores)),
    );

    it.effect("a re-claim fences off the previous attempt, even for the same worker", () =>
      Effect.gen(function* () {
        const automation = testAutomation(1);
        const run = testRun(1, automation, 1);
        const store = yield* seed([automation], [run]);
        const logs = yield* RunLogStore;
        yield* claim("w1", 1, 10);
        yield* store.expireLeases(at(71));
        const [again] = yield* claim("w1", 1, 72);
        expect(again).toMatchObject({ id: run.id, attempt: 2, workerId: "w1" });

        const first = { id: run.id, workerId: "w1", attempt: 1 };
        const second = { ...first, attempt: 2 };
        const line = [{ stream: "stdout", text: "old\n", at: at(73) }] as const;
        const outcome = {
          status: "succeeded",
          exitCode: 0,
          error: null,
          result: null,
          finishedAt: at(74),
        } as const;
        expect(yield* store.heartbeat({ ...first, leaseExpiresAt: at(200) })).toBeUndefined();
        expect(yield* logs.append({ ...first, chunks: line })).toBeUndefined();
        expect(yield* store.finish({ ...first, ...outcome })).toBeUndefined();
        expect(yield* logs.lastSeq(run.id)).toBe(0);
        expect(yield* store.get(run.id)).toMatchObject({ status: "running", attempt: 2 });

        expect(yield* store.heartbeat({ ...second, leaseExpiresAt: at(200) })).toMatchObject({
          leaseExpiresAt: at(200),
        });
        expect(yield* store.finish({ ...second, ...outcome })).toMatchObject({
          status: "succeeded",
        });
      }).pipe(Effect.provide(stores)),
    );

    it.effect("cancel stops a queued run, flags a running one and leaves a finished one", () =>
      Effect.gen(function* () {
        const automation = testAutomation(1, { concurrency: 1 });
        const running = testRun(1, automation, 1);
        const queued = testRun(2, automation, 2);
        const finished = testRun(3, automation, 3, {
          status: "succeeded",
          exitCode: 0,
          finishedAt: at(4),
        });
        const store = yield* seed([automation], [running, queued, finished]);
        yield* claim("w1", 1, 10);

        expect(yield* store.cancel({ id: queued.id, finishedAt: at(11) })).toEqual({
          ...queued,
          status: "cancelled",
          cancelRequested: true,
          finishedAt: at(11),
        });
        expect(yield* store.cancel({ id: running.id, finishedAt: at(11) })).toMatchObject({
          status: "running",
          cancelRequested: true,
          finishedAt: null,
        });
        expect(yield* store.cancel({ id: finished.id, finishedAt: at(11) })).toEqual(finished);
        const unknown = RunId.make(`run_${idBody(99)}`);
        expect(yield* store.cancel({ id: unknown, finishedAt: at(11) })).toBeUndefined();
      }).pipe(Effect.provide(stores)),
    );

    it.effect("expireLeases requeues, interrupts or cancels each run whose lease ended", () =>
      Effect.gen(function* () {
        const automation = testAutomation(1, { concurrency: 4 });
        const requeued = testRun(1, automation, 1, { maxAttempts: 2 });
        const interrupted = testRun(2, automation, 2, { maxAttempts: 1 });
        const cancelled = testRun(3, automation, 3);
        const alive = testRun(4, automation, 4);
        const store = yield* seed([automation], [requeued, interrupted, cancelled, alive]);
        const gone = testAutomation(2);
        const orphaned = testRun(5, gone, 0);
        yield* seed([gone], [orphaned]);
        yield* claim("w1", 4, 10);
        yield* store.cancel({ id: cancelled.id, finishedAt: at(11) });
        yield* (yield* AutomationStore).remove({ id: gone.id, finishedAt: at(12) });
        yield* claim("w1", 1, 50);

        expect(yield* store.expireLeases(at(70))).toEqual({
          requeued: [],
          interrupted: [],
          cancelled: [],
        });
        const released = { workerId: null, leaseExpiresAt: null, attempt: 1, startedAt: at(10) };
        const expired = yield* store.expireLeases(at(71));
        const byId = (a: Run, b: Run) => a.id.localeCompare(b.id);
        expect({ ...expired, cancelled: [...expired.cancelled].sort(byId) }).toEqual({
          requeued: [{ ...requeued, ...released, status: "queued" }],
          interrupted: [
            {
              ...interrupted,
              ...released,
              status: "interrupted",
              error: "worker lost after 1 of 1 attempts",
              finishedAt: at(71),
            },
          ],
          cancelled: [
            {
              ...cancelled,
              ...released,
              status: "cancelled",
              cancelRequested: true,
              error: LOST_WHILE_CANCELLING,
              finishedAt: at(71),
            },
            {
              ...orphaned,
              ...released,
              status: "cancelled",
              cancelRequested: true,
              error: LOST_AFTER_DELETE,
              finishedAt: at(71),
            },
          ],
        });
        expect((yield* store.get(alive.id))?.status).toBe("running");

        const [resumed] = yield* claim("w2", 1, 80);
        expect(resumed).toMatchObject({
          id: requeued.id,
          attempt: 2,
          workerId: "w2",
          startedAt: at(10),
        });
      }).pipe(Effect.provide(stores)),
    );

    it.effect("appends logs only for the worker that holds the run's lease", () =>
      Effect.gen(function* () {
        const automation = testAutomation(1);
        const run = testRun(1, automation, 1);
        const store = yield* seed([automation], [run]);
        const logs = yield* RunLogStore;
        const chunk = (text: string) => ({ stream: "stdout", text, at: at(11) }) as const;
        const append = (workerId: string, texts: ReadonlyArray<string>) =>
          logs.append({ id: run.id, workerId, attempt: 1, chunks: texts.map(chunk) });

        expect(yield* append("w1", ["early"])).toBeUndefined();
        yield* claim("w1", 1, 10);
        expect(yield* append("w1", ["one", "two"])).toBe(2);
        expect(yield* append("w1", [])).toBe(2);
        expect(yield* append("w2", ["intruder"])).toBeUndefined();
        expect(yield* append("w1", ["three"])).toBe(3);
        yield* store.finish({
          id: run.id,
          workerId: "w1",
          attempt: 1,
          status: "succeeded",
          exitCode: 0,
          error: null,
          result: null,
          finishedAt: at(12),
        });
        expect(yield* append("w1", ["late"])).toBeUndefined();

        const page = yield* logs.list(run.id, { after: 1, limit: 10 });
        expect(page.map((each) => [each.seq, each.text])).toEqual([
          [2, "two"],
          [3, "three"],
        ]);
        expect(yield* logs.lastSeq(run.id)).toBe(3);
      }).pipe(Effect.provide(stores)),
    );

    it.effect("appends a full request of large chunks in order", () =>
      Effect.gen(function* () {
        const automation = testAutomation(1);
        const run = testRun(1, automation, 1);
        yield* seed([automation], [run]);
        yield* claim("w1", 1, 10);
        const logs = yield* RunLogStore;
        // 600 KB of text in all, more than one D1 statement binds.
        const texts = Array.from(
          { length: MAX_LOG_CHUNKS_PER_REQUEST },
          (_, n) => `line ${n} ${"x".repeat(600)}\n`,
        );
        const chunks = texts.map((text) => ({ stream: "stdout", text, at: at(11) }) as const);
        const lease = { id: run.id, workerId: "w1", attempt: 1 };
        expect(yield* logs.append({ ...lease, chunks })).toBe(MAX_LOG_CHUNKS_PER_REQUEST);
        expect(yield* logs.append({ ...lease, chunks: chunks.slice(0, 1) })).toBe(
          MAX_LOG_CHUNKS_PER_REQUEST + 1,
        );
        const page = yield* logs.list(run.id, { after: 0, limit: MAX_LOG_CHUNKS_PER_REQUEST });
        expect(page.map((each) => each.text)).toEqual(texts);
        expect(page.map((each) => each.seq)).toEqual(texts.map((_, n) => n + 1));
      }).pipe(Effect.provide(stores)),
    );

    it.effect("appends each span once, in order, only for the lease's holder", () =>
      Effect.gen(function* () {
        const automation = testAutomation(1);
        const run = testRun(1, automation, 1);
        const store = yield* seed([automation], [run]);
        const spans = yield* RunSpanStore;
        const append = (attempt: number, names: ReadonlyArray<string>, text = "") =>
          spans.append({
            id: run.id,
            workerId: "w1",
            attempt,
            spans: names.map((name) => testSpan(name, text)),
          });
        const names = Effect.map(spans.list(run.id, { after: 0, limit: 100 }), (all) =>
          all.map((span) => [span.name, span.attempt]),
        );

        expect(yield* append(1, ["early"])).toBeUndefined();
        expect(yield* spans.lastSeq(run.id)).toBe(0);
        yield* claim("w1", 1, 10);
        expect(yield* append(1, ["a", "b"])).toBe(2);
        // A batch sent again after a lost answer, with one new span: the first write stays.
        yield* append(1, ["a", "b", "c", "c"], "again");
        const [first] = yield* spans.list(run.id, { after: 0, limit: 1 });
        expect(first).toEqual({ runId: run.id, seq: 1, attempt: 1, ...testSpan("a") });

        yield* store.expireLeases(at(71));
        yield* claim("w1", 1, 72);
        expect(yield* append(1, ["stale"])).toBeUndefined();
        yield* append(2, ["d"]);
        expect(yield* names).toEqual([
          ["a", 1],
          ["b", 1],
          ["c", 1],
          ["d", 2],
        ]);

        const all = yield* spans.list(run.id, { after: 0, limit: 100 });
        const last = all.at(-1);
        expect(yield* spans.lastSeq(run.id)).toBe(last?.seq);
        expect(yield* spans.list(run.id, { after: all[2]?.seq ?? 0, limit: 100 })).toEqual([last]);
      }).pipe(Effect.provide(stores)),
    );

    it.effect("appends a full request of the largest spans", () =>
      Effect.gen(function* () {
        const automation = testAutomation(1);
        const run = testRun(1, automation, 1);
        yield* seed([automation], [run]);
        yield* claim("w1", 1, 10);
        const spans = yield* RunSpanStore;
        // 3 MB in all, more than one D1 statement binds; quotes double when the JSON is nested.
        const sent = Array.from({ length: MAX_SPANS_PER_REQUEST }, (_, n) =>
          testSpan(`span ${n}`, '"'.repeat(15_000)),
        );
        const lease = { id: run.id, workerId: "w1", attempt: 1 };
        expect(yield* spans.append({ ...lease, spans: sent })).toBe(MAX_SPANS_PER_REQUEST);
        const stored = yield* spans.list(run.id, { after: 0, limit: MAX_SPANS_PER_REQUEST });
        expect(stored.map(({ name, attributes }) => ({ name, attributes }))).toEqual(
          sent.map(({ name, attributes }) => ({ name, attributes })),
        );
      }).pipe(Effect.provide(stores)),
    );

    it.effect("lists newest first, filtered by automation and status, up to the limit", () =>
      Effect.gen(function* () {
        const a = testAutomation(1, { concurrency: 2 });
        const b = testAutomation(2);
        const runs = [testRun(1, a, 1), testRun(2, a, 2), testRun(3, b, 3)];
        const store = yield* seed([a, b], runs);
        yield* claim("w1", 1, 10);

        expect(ids(yield* store.list({ limit: 10 }))).toEqual([
          runs[2]?.id,
          runs[1]?.id,
          runs[0]?.id,
        ]);
        expect(ids(yield* store.list({ automationId: a.id, limit: 10 }))).toEqual([
          runs[1]?.id,
          runs[0]?.id,
        ]);
        expect(ids(yield* store.list({ status: "queued", limit: 1 }))).toEqual([runs[2]?.id]);
        expect(ids(yield* store.list({ status: "running", limit: 10 }))).toEqual([runs[0]?.id]);
      }).pipe(Effect.provide(stores)),
    );
  });

  describe(`${name} NotificationStore contract`, () => {
    it.effect("records notifications and lists newest first, filtered and limited", () =>
      Effect.gen(function* () {
        const store = yield* NotificationStore;
        const a = testAutomation(1);
        const b = testAutomation(2);
        const run1 = RunId.make(`run_${idBody(1)}`);
        const run2 = RunId.make(`run_${idBody(2)}`);
        const first = testNotification(1, a, run1, 1);
        const second = testNotification(2, a, run2, 2, {
          status: "failed",
          reason: "notification webhook answered 500",
        });
        const third = testNotification(3, b, run1, 3);
        for (const notification of [first, second, third]) yield* store.record(notification);

        expect(yield* store.list({ limit: 10 })).toEqual([third, second, first]);
        expect(yield* store.list({ automationId: a.id, limit: 10 })).toEqual([second, first]);
        expect(yield* store.list({ runId: run1, limit: 10 })).toEqual([third, first]);
        expect(yield* store.list({ automationId: a.id, runId: run2, limit: 10 })).toEqual([second]);
        expect(yield* store.list({ limit: 1 })).toEqual([third]);
      }).pipe(Effect.provide(stores)),
    );
  });

  describe(`${name} ScheduleStore contract`, () => {
    it.effect("claims a slot only when it is newer than the stored one", () =>
      Effect.gen(function* () {
        const store = yield* ScheduleStore;
        const a = testAutomation(1);
        const b = testAutomation(2);
        expect(yield* store.get(a.id)).toBeUndefined();

        expect(yield* store.claimSlot({ automationId: a.id, slot: at(5) })).toBe(true);
        expect(yield* store.get(a.id)).toEqual({ automationId: a.id, lastSlot: at(5) });
        expect(yield* store.claimSlot({ automationId: a.id, slot: at(5) })).toBe(false);
        expect(yield* store.claimSlot({ automationId: a.id, slot: at(4) })).toBe(false);
        expect(yield* store.get(a.id)).toEqual({ automationId: a.id, lastSlot: at(5) });
        expect(yield* store.claimSlot({ automationId: a.id, slot: at(6) })).toBe(true);
        expect(yield* store.get(a.id)).toEqual({ automationId: a.id, lastSlot: at(6) });

        expect(yield* store.claimSlot({ automationId: b.id, slot: at(1) })).toBe(true);
        expect(yield* store.get(b.id)).toEqual({ automationId: b.id, lastSlot: at(1) });
        expect(yield* store.get(a.id)).toEqual({ automationId: a.id, lastSlot: at(6) });
      }).pipe(Effect.provide(stores)),
    );

    it.effect("claims one slot atomically: two concurrent claims never both win", () =>
      Effect.gen(function* () {
        const store = yield* ScheduleStore;
        const automation = testAutomation(1);
        const claimed = yield* Effect.all(
          [
            store.claimSlot({ automationId: automation.id, slot: at(5) }),
            store.claimSlot({ automationId: automation.id, slot: at(5) }),
          ],
          { concurrency: "unbounded" },
        );
        expect(claimed.filter((won) => won)).toHaveLength(1);
        expect(yield* store.get(automation.id)).toEqual({
          automationId: automation.id,
          lastSlot: at(5),
        });
      }).pipe(Effect.provide(stores)),
    );
  });

  describe(`${name} TeamStore contract`, () => {
    it.effect("keeps one invitation per address, until it expires", () =>
      Effect.gen(function* () {
        const store = yield* TeamStore;
        const invitation = (n: number, email: string, expires: number): Invitation => ({
          id: InvitationId.make(`inv_${idBody(n)}`),
          email,
          role: "member",
          invitedBy: "Ada",
          createdAt: at(n),
          expiresAt: at(expires),
        });
        const first = invitation(1, "a@example.com", 10);
        const other = invitation(2, "b@example.com", 30);
        const again: Invitation = { ...invitation(3, "a@example.com", 20), role: "admin" };
        yield* store.putInvitation(first);
        yield* store.putInvitation(other);
        expect(yield* store.findInvitation("a@example.com", at(9))).toEqual(first);
        yield* store.putInvitation(again);

        expect(yield* store.getInvitation(first.id)).toBeUndefined();
        expect(yield* store.getInvitation(again.id)).toEqual(again);
        expect(yield* store.listInvitations(at(19))).toEqual([again, other]);
        expect(yield* store.listInvitations(at(20))).toEqual([other]);
        expect(yield* store.findInvitation("a@example.com", at(20))).toBeUndefined();
        yield* store.removeInvitation(other.id);
        expect(yield* store.findInvitation("b@example.com", at(0))).toBeUndefined();
      }).pipe(Effect.provide(stores)),
    );
  });

  describe(`${name} AutomationStore and SecretStore contract`, () => {
    it.effect("update writes only a record that exists, and says whether it did", () =>
      Effect.gen(function* () {
        const automations = yield* AutomationStore;
        const automation = testAutomation(1);
        expect(yield* automations.update(automation)).toBe(false);
        expect(yield* automations.get(automation.id)).toBeUndefined();
        yield* automations.insert(automation);
        const renamed = { ...automation, name: "renamed", updatedAt: at(5) };
        expect(yield* automations.update(renamed)).toBe(true);
        expect(yield* automations.get(automation.id)).toEqual(renamed);
        yield* automations.remove({ id: automation.id, finishedAt: at(6) });
        expect(yield* automations.update(renamed)).toBe(false);
        expect(yield* automations.get(automation.id)).toBeUndefined();

        const secrets = yield* SecretStore;
        const secret = {
          id: SecretId.make(`sec_${idBody(1)}`),
          name: "API_KEY",
          description: "",
          ciphertext: "c1",
          iv: "i1",
          createdAt: at(0),
          updatedAt: at(0),
          lastUsedAt: null,
        };
        const change = {
          id: secret.id,
          description: "rotated",
          ciphertext: "c2",
          iv: "i2",
          updatedAt: at(5),
        };
        expect(yield* secrets.update(change)).toBe(false);
        expect(yield* secrets.get(secret.id)).toBeUndefined();
        yield* secrets.insert(secret);
        expect(yield* secrets.update(change)).toBe(true);
        expect(yield* secrets.get(secret.id)).toEqual({ ...secret, ...change });
        yield* secrets.remove(secret.id);
        expect(yield* secrets.update(change)).toBe(false);
        expect(yield* secrets.get(secret.id)).toBeUndefined();
      }).pipe(Effect.provide(stores)),
    );
  });
};
