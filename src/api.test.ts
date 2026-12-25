import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted, Schema } from "effect";
import { testCore } from "./core/testing.ts";
import { AutomationStore } from "./core/stores.ts";
import { Automation } from "./domain/Automation.ts";
import { Delivery, HookResponse } from "./domain/Delivery.ts";
import { ScheduleTickResult } from "./domain/Schedule.ts";
import { testAutomation, testSpan } from "./domain/testing.ts";
import {
  ClaimResponse,
  HeartbeatResponse,
  LogsResponse,
  MAX_LOG_CHUNK_CHARS,
} from "./domain/Executor.ts";
import { Notification } from "./domain/Notification.ts";
import { Run, RunLogPage } from "./domain/Run.ts";
import { Secret } from "./domain/Secret.ts";
import { RunSpanPage } from "./domain/Span.ts";
import { ErrorBody } from "./http/respond.ts";
import { apiAuthLayer, type Fetch, inProcessApi } from "./http/testing.ts";
import { apiPaths } from "./routes.ts";

const ADMIN = "admin-token";
const EXECUTOR = "executor-token";

const Ok = Schema.Struct({ ok: Schema.Literal(true) });

type Call = {
  readonly body?: unknown;
  readonly raw?: string;
  readonly token?: string;
  readonly cookie?: string;
};

const send = (fetch: Fetch, method: string, path: string, call: Call = {}) =>
  Effect.tryPromise(async () => {
    const headers = new Headers();
    if (call.token !== undefined) headers.set("authorization", `Bearer ${call.token}`);
    if (call.cookie !== undefined) headers.set("cookie", call.cookie);
    const body = call.raw ?? (call.body === undefined ? undefined : JSON.stringify(call.body));
    if (body !== undefined) headers.set("content-type", "application/json");
    const response = await fetch(path, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text };
  });

const decode = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, text: string): S["Type"] =>
  Schema.decodeUnknownSync(Schema.fromJsonString(schema))(text);

/** Sends and decodes, expecting `status`. */
const expectJson = <S extends Schema.ConstraintDecoder<unknown>>(
  fetch: Fetch,
  method: string,
  path: string,
  status: number,
  schema: S,
  call: Call = {},
) =>
  Effect.gen(function* () {
    const response = yield* send(fetch, method, path, call);
    expect({ status: response.status, text: response.text }).toMatchObject({ status });
    return decode(schema, response.text);
  });

const withAuth = (tokens: { readonly admin?: string; readonly executor?: string }) =>
  Layer.mergeAll(testCore(), apiAuthLayer(tokens));

const admin = { token: ADMIN };
const executor = { token: EXECUTOR };

describe("auto API", () => {
  it.effect("answers health without auth and unknown routes with a NotFound error", () =>
    Effect.gen(function* () {
      const fetch = yield* inProcessApi;
      const health = yield* send(fetch, "GET", "/api/health");
      expect(health.status).toBe(200);
      expect(health.headers.get("cache-control")).toBe("no-store");
      expect(health.headers.get("x-content-type-options")).toBe("nosniff");
      expect(JSON.parse(health.text)).toEqual({ name: "auto", status: "ok" });
      expect(yield* expectJson(fetch, "GET", "/api/nope", 404, ErrorBody, admin)).toEqual({
        error: "not found",
        code: "NotFound",
      });
    }).pipe(Effect.provide(withAuth({ admin: ADMIN, executor: EXECUTOR }))),
  );

  it.effect(
    "requires the admin token or session cookie, and the executor token for executors",
    () =>
      Effect.gen(function* () {
        const fetch = yield* inProcessApi;
        expect(yield* expectJson(fetch, "GET", "/api/automations", 401, ErrorBody)).toMatchObject({
          code: "Unauthorized",
        });
        yield* expectJson(fetch, "GET", "/api/automations", 401, ErrorBody, { token: "wrong" });
        yield* expectJson(fetch, "GET", "/api/automations", 200, Schema.Array(Automation), admin);

        yield* expectJson(fetch, "POST", "/api/session", 401, ErrorBody, {
          body: { token: "wrong" },
        });
        const login = yield* send(fetch, "POST", "/api/session", { body: { token: ADMIN } });
        expect(login.status).toBe(200);
        const setCookie = login.headers.get("set-cookie") ?? "";
        expect(setCookie).toMatch(/^auto_session=[0-9a-f]{64};/);
        expect(setCookie).toContain("HttpOnly");
        expect(setCookie).not.toContain(ADMIN);
        expect(setCookie).not.toContain("Secure");
        const httpsLogin = yield* send(fetch, "POST", "https://auto.test/api/session", {
          body: { token: ADMIN },
        });
        expect(httpsLogin.headers.get("set-cookie")).toContain("Secure");
        const cookie = setCookie.split(";")[0] ?? "";
        yield* expectJson(fetch, "GET", "/api/runs", 200, Schema.Array(Run), { cookie });
        yield* expectJson(fetch, "GET", "/api/runs", 401, ErrorBody, {
          cookie: "auto_session=forged",
        });
        const logout = yield* send(fetch, "DELETE", "/api/session");
        expect(logout.headers.get("set-cookie")).toMatch(
          /^auto_session=;.*Expires=Thu, 01 Jan 1970/,
        );

        const claim = { body: { workerId: "w1", slots: 1 } };
        yield* expectJson(fetch, "POST", "/api/executor/claim", 401, ErrorBody, {
          ...claim,
          ...admin,
        });
        yield* expectJson(fetch, "POST", "/api/executor/claim", 200, ClaimResponse, {
          ...claim,
          ...executor,
        });
        yield* expectJson(fetch, "GET", "/api/executor/claim", 404, ErrorBody, executor);
      }).pipe(Effect.provide(withAuth({ admin: ADMIN, executor: EXECUTOR }))),
  );

  it.effect("is open when no tokens are configured", () =>
    Effect.gen(function* () {
      const fetch = yield* inProcessApi;
      yield* expectJson(fetch, "GET", "/api/automations", 200, Schema.Array(Automation));
      yield* expectJson(fetch, "POST", "/api/executor/claim", 200, ClaimResponse, {
        body: { workerId: "w1", slots: 1 },
      });
      yield* expectJson(fetch, "POST", "/api/session", 200, Ok, { body: { token: "anything" } });
    }).pipe(Effect.provide(withAuth({}))),
  );

  it.effect("closes the executor routes when only the admin token is configured", () =>
    Effect.gen(function* () {
      const fetch = yield* inProcessApi;
      const claim = { body: { workerId: "w1", slots: 1 } };
      for (const credentials of [{}, admin, { token: "anything" }]) {
        const error = yield* expectJson(fetch, "POST", "/api/executor/claim", 401, ErrorBody, {
          ...claim,
          ...credentials,
        });
        expect(error.code).toBe("Unauthorized");
      }
    }).pipe(Effect.provide(withAuth({ admin: ADMIN }))),
  );

  it.effect("creates, reads, patches and deletes automations, with typed 4xx errors", () =>
    Effect.gen(function* () {
      const fetch = yield* inProcessApi;
      const created = yield* expectJson(fetch, "POST", "/api/automations", 201, Automation, {
        ...admin,
        body: {
          name: "hello",
          repo: "examples/hello-auto",
          env: [{ key: "GREETING", value: "hola" }],
        },
      });
      expect(created).toMatchObject({
        name: "hello",
        autoDir: ".auto",
        concurrency: 1,
        dedupe: "active",
      });
      const path = `/api/automations/${created.id}`;
      expect(yield* expectJson(fetch, "GET", path, 200, Automation, admin)).toEqual(created);

      const patched = yield* expectJson(fetch, "PATCH", path, 200, Automation, {
        ...admin,
        body: { concurrency: 4, dedupe: "none" },
      });
      expect(patched).toMatchObject({ concurrency: 4, dedupe: "none", env: created.env });

      const invalid = yield* expectJson(fetch, "POST", "/api/automations", 400, ErrorBody, {
        ...admin,
        body: { name: "x", repo: "  " },
      });
      expect(invalid).toEqual({
        error: 'repo is required\n  at ["body"]["repo"]',
        code: "InvalidRequest",
      });
      const unbound = yield* expectJson(fetch, "POST", "/api/automations", 400, ErrorBody, {
        ...admin,
        body: { name: "x", repo: "r", secrets: [{ secret: "NOPE" }] },
      });
      expect(unbound).toEqual({ error: "unknown secret: NOPE", code: "InvalidAutomation" });
      for (const call of [
        { raw: "{not-json" },
        { body: { repo: "r" } },
        { body: { name: "x", repo: "r", dedupe: "x" } },
      ]) {
        const error = yield* expectJson(fetch, "POST", "/api/automations", 400, ErrorBody, {
          ...admin,
          ...call,
        });
        expect(error.code).toBe("InvalidRequest");
      }
      yield* expectJson(fetch, "GET", "/api/automations/not-an-id", 400, ErrorBody, admin);

      expect(yield* expectJson(fetch, "DELETE", path, 200, Ok, admin)).toEqual({ ok: true });
      expect(yield* expectJson(fetch, "GET", path, 404, ErrorBody, admin)).toEqual({
        error: `automation not found: ${created.id}`,
        code: "AutomationNotFound",
      });
    }).pipe(Effect.provide(withAuth({ admin: ADMIN }))),
  );

  it.effect("queues a run from a hook, and serves it to an executor through finish and logs", () =>
    Effect.gen(function* () {
      const fetch = yield* inProcessApi;
      const automation = yield* expectJson(fetch, "POST", "/api/automations", 201, Automation, {
        ...admin,
        body: { name: "hello", repo: "examples/hello-auto" },
      });
      const hooked = yield* expectJson(
        fetch,
        "POST",
        `/hooks/${automation.id}`,
        202,
        HookResponse,
        {
          body: { name: "auto" },
        },
      );
      expect(hooked.delivery.status).toBe("accepted");
      const run = hooked.run;
      if (run === null) return expect.unreachable();
      expect(run).toMatchObject({
        status: "queued",
        event: { name: "auto" },
        deliveryId: hooked.delivery.id,
      });
      yield* expectJson(fetch, "POST", `/hooks/${automation.id}`, 400, ErrorBody, { raw: "{nope" });
      yield* expectJson(fetch, "POST", `/hooks/aut_${"0".repeat(26)}`, 404, ErrorBody, {
        body: {},
      });
      const malformed = yield* expectJson(fetch, "POST", "/hooks/not-an-id", 404, ErrorBody, {
        body: {},
      });
      expect(malformed.code).toBe("AutomationNotFound");

      const listed = yield* expectJson(
        fetch,
        "GET",
        `/api/runs?automationId=${automation.id}&status=queued&limit=5`,
        200,
        Schema.Array(Run),
        admin,
      );
      expect(listed.map((entry) => entry.id)).toContain(run.id);
      for (const query of ["status=bogus", "limit=0", "limit=501", "limit=1.5"]) {
        yield* expectJson(fetch, "GET", `/api/runs?${query}`, 400, ErrorBody, admin);
      }
      yield* expectJson(fetch, "GET", "/api/runs?limit=500", 200, Schema.Array(Run), admin);
      yield* expectJson(fetch, "GET", `/api/runs/${run.id}/logs?after=-1`, 400, ErrorBody, admin);
      yield* expectJson(fetch, "GET", "/api/deliveries?limit=501", 400, ErrorBody, admin);
      yield* expectJson(fetch, "POST", `/api/runs/${run.id}/retry`, 409, ErrorBody, admin);

      const claimed = yield* expectJson(fetch, "POST", "/api/executor/claim", 200, ClaimResponse, {
        ...executor,
        body: { workerId: "w1", slots: 1 },
      });
      expect(claimed.runs[0]?.run.id).toBe(run.id);
      const runPath = `/api/executor/runs/${run.id}`;
      const beat = yield* expectJson(
        fetch,
        "POST",
        `${runPath}/heartbeat`,
        200,
        HeartbeatResponse,
        {
          ...executor,
          body: { workerId: "w1", attempt: 1 },
        },
      );
      expect(beat.cancelRequested).toBe(false);
      for (const lease of [
        { workerId: "w2", attempt: 1 },
        { workerId: "w1", attempt: 2 },
      ]) {
        const lost = yield* expectJson(fetch, "POST", `${runPath}/heartbeat`, 409, ErrorBody, {
          ...executor,
          body: lease,
        });
        expect(lost.code).toBe("LeaseLost");
      }
      const oversized = yield* expectJson(fetch, "POST", `${runPath}/logs`, 400, ErrorBody, {
        ...executor,
        body: {
          workerId: "w1",
          attempt: 1,
          chunks: [{ stream: "stdout", text: "x".repeat(MAX_LOG_CHUNK_CHARS + 1) }],
        },
      });
      expect(oversized.code).toBe("InvalidRequest");
      const logged = yield* expectJson(fetch, "POST", `${runPath}/logs`, 200, LogsResponse, {
        ...executor,
        body: {
          workerId: "w1",
          attempt: 1,
          chunks: [{ stream: "stdout", text: "hola, auto!\n" }],
        },
      });
      expect(logged.lastSeq).toBe(1);
      const finished = yield* expectJson(fetch, "POST", `${runPath}/finish`, 200, Run, {
        ...executor,
        body: {
          workerId: "w1",
          attempt: 1,
          status: "succeeded",
          exitCode: 0,
          error: null,
          result: { ok: true, nested: [1, "two"] },
        },
      });
      expect(finished.status).toBe("succeeded");
      expect(finished.result).toEqual({ ok: true, nested: [1, "two"] });

      const page = yield* expectJson(
        fetch,
        "GET",
        `/api/runs/${run.id}/logs?after=0`,
        200,
        RunLogPage,
        admin,
      );
      expect(page).toMatchObject({
        lastSeq: 1,
        done: true,
        chunks: [{ seq: 1, text: "hola, auto!\n" }],
      });
      const retried = yield* expectJson(
        fetch,
        "POST",
        `/api/runs/${run.id}/retry`,
        201,
        Run,
        admin,
      );
      expect(retried).toMatchObject({ status: "queued", event: { name: "auto" } });
      const cancelled = yield* expectJson(
        fetch,
        "POST",
        `/api/runs/${retried.id}/cancel`,
        200,
        Run,
        admin,
      );
      expect(cancelled.status).toBe("cancelled");
      expect(yield* expectJson(fetch, "GET", `/api/runs/${retried.id}`, 200, Run, admin)).toEqual(
        cancelled,
      );
    }).pipe(Effect.provide(withAuth({ admin: ADMIN, executor: EXECUTOR }))),
  );

  it.effect(
    "never returns a secret value outside a claim, and blocks deleting a bound secret",
    () =>
      Effect.gen(function* () {
        const fetch = yield* inProcessApi;
        const value = "super-secret-value-123";
        const responses: string[] = [];
        const record = (method: string, path: string, call: Call = {}) =>
          send(fetch, method, path, { ...admin, ...call }).pipe(
            Effect.tap((response) => Effect.sync(() => responses.push(response.text))),
          );

        const created = decode(
          Secret,
          (yield* record("POST", "/api/secrets", { body: { name: "GH_TOKEN", value } })).text,
        );
        const automation = decode(
          Automation,
          (yield* record("POST", "/api/automations", {
            body: { name: "bound", repo: "examples/hello-auto", secrets: [{ secret: "GH_TOKEN" }] },
          })).text,
        );
        yield* record("GET", "/api/secrets");
        const got = decode(Secret, (yield* record("GET", `/api/secrets/${created.id}`)).text);
        expect(got.usedBy).toEqual([automation.id]);
        yield* record("PATCH", `/api/secrets/${created.id}`, { body: { description: "GitHub" } });
        yield* record("GET", `/api/automations/${automation.id}`);
        yield* record("POST", `/hooks/${automation.id}`, { body: {} });
        yield* record("GET", "/api/runs");
        yield* record("GET", "/api/deliveries");

        const inUse = yield* record("DELETE", `/api/secrets/${created.id}`);
        expect(inUse.status).toBe(409);
        expect(decode(ErrorBody, inUse.text).code).toBe("SecretInUse");
        for (const text of responses) expect(text).not.toContain(value);

        yield* expectJson(fetch, "POST", "/api/secrets", 409, ErrorBody, {
          ...admin,
          body: { name: "GH_TOKEN", value: "x" },
        });
        yield* expectJson(fetch, "POST", "/api/secrets", 400, ErrorBody, {
          ...admin,
          body: { name: "lower", value: "x" },
        });

        const claimed = yield* expectJson(
          fetch,
          "POST",
          "/api/executor/claim",
          200,
          ClaimResponse,
          {
            ...executor,
            body: { workerId: "w1", slots: 1 },
          },
        );
        const revealed = claimed.runs[0]?.secrets.map((secret) => ({
          env: secret.env,
          value: Redacted.value(secret.value),
        }));
        expect(revealed).toEqual([{ env: "GH_TOKEN", value }]);
      }).pipe(Effect.provide(withAuth({ admin: ADMIN, executor: EXECUTOR }))),
  );

  it.effect("notifies on a failed run and lists the notification attempts", () =>
    Effect.gen(function* () {
      const fetch = yield* inProcessApi;
      yield* expectJson(fetch, "POST", "/api/secrets", 201, Secret, {
        ...admin,
        body: { name: "SLACK_WEBHOOK", value: "https://hooks.slack.example/services/T/B/X" },
      });
      const automation = yield* expectJson(fetch, "POST", "/api/automations", 201, Automation, {
        ...admin,
        body: {
          name: "notify",
          repo: "examples/hello-auto",
          notify: { secret: "SLACK_WEBHOOK" },
        },
      });
      expect(automation.notify).toEqual({
        secret: "SLACK_WEBHOOK",
        on: ["failed", "interrupted"],
      });
      yield* expectJson(fetch, "GET", "/api/notifications", 200, Schema.Array(Notification), admin);

      const hooked = yield* expectJson(
        fetch,
        "POST",
        `/hooks/${automation.id}`,
        202,
        HookResponse,
        { body: { name: "auto" } },
      );
      const run = hooked.run;
      if (run === null) return expect.unreachable();
      yield* expectJson(fetch, "POST", "/api/executor/claim", 200, ClaimResponse, {
        ...executor,
        body: { workerId: "w1", slots: 1 },
      });
      const finished = yield* expectJson(
        fetch,
        "POST",
        `/api/executor/runs/${run.id}/finish`,
        200,
        Run,
        {
          ...executor,
          body: {
            workerId: "w1",
            attempt: 1,
            status: "failed",
            exitCode: 2,
            error: "boom",
            result: { ok: false },
          },
        },
      );
      expect(finished.status).toBe("failed");

      const listed = yield* expectJson(
        fetch,
        "GET",
        `/api/notifications?automationId=${automation.id}&runId=${run.id}`,
        200,
        Schema.Array(Notification),
        admin,
      );
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({
        automationId: automation.id,
        runId: run.id,
        secret: "SLACK_WEBHOOK",
        status: "failed",
        reason: "no notification sender in this environment",
      });
      expect(
        yield* expectJson(
          fetch,
          "GET",
          "/api/notifications?limit=1",
          200,
          Schema.Array(Notification),
          admin,
        ),
      ).toEqual([listed[0]]);
      for (const query of ["limit=0", "limit=501", "automationId=nope", "runId=nope"]) {
        yield* expectJson(fetch, "GET", `/api/notifications?${query}`, 400, ErrorBody, admin);
      }
      const patched = yield* expectJson(
        fetch,
        "PATCH",
        `/api/automations/${automation.id}`,
        200,
        Automation,
        { ...admin, body: { notify: null } },
      );
      expect(patched.notify).toBeNull();
    }).pipe(Effect.provide(withAuth({ admin: ADMIN, executor: EXECUTOR }))),
  );

  it.effect("rejects an invalid schedule trigger with the cron parser's message", () =>
    Effect.gen(function* () {
      const fetch = yield* inProcessApi;
      const invalid = yield* expectJson(fetch, "POST", apiPaths.automations(), 400, ErrorBody, {
        ...admin,
        body: { name: "bad", repo: "r", trigger: { kind: "schedule", cron: "bad" } },
      });
      expect(invalid.code).toBe("InvalidRequest");
      expect(invalid.error).toContain(
        "invalid cron expression: Invalid number of segments in cron expression",
      );
    }).pipe(Effect.provide(withAuth({ admin: ADMIN }))),
  );

  it.effect("runs one scheduler tick for the admin, firing due automations once", () =>
    Effect.gen(function* () {
      const fetch = yield* inProcessApi;
      const unauthorized = yield* expectJson(
        fetch,
        "POST",
        apiPaths.scheduleTick(),
        401,
        ErrorBody,
      );
      expect(unauthorized.code).toBe("Unauthorized");

      const automation = testAutomation({
        createdAt: "1969-12-31T00:00:00.000Z",
        updatedAt: "1969-12-31T00:00:00.000Z",
        trigger: { kind: "schedule", cron: "0 0 1 1 *" },
      });
      yield* (yield* AutomationStore).insert(automation);

      const tick = yield* expectJson(
        fetch,
        "POST",
        apiPaths.scheduleTick(),
        200,
        ScheduleTickResult,
        admin,
      );
      expect(tick).toEqual({ fired: [automation.id], ignored: [] });
      const again = yield* expectJson(
        fetch,
        "POST",
        apiPaths.scheduleTick(),
        200,
        ScheduleTickResult,
        admin,
      );
      expect(again).toEqual({ fired: [], ignored: [] });

      const deliveries = yield* expectJson(
        fetch,
        "GET",
        `/api/deliveries?automationId=${automation.id}`,
        200,
        Schema.Array(Delivery),
        admin,
      );
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]).toMatchObject({
        source: "schedule",
        status: "accepted",
        dedupeKey: expect.stringMatching(/^schedule:/),
        event: {
          source: "schedule",
          cron: "0 0 1 1 *",
          timezone: "UTC",
          scheduledFor: expect.stringMatching(/^1970-01-01T00:00:00\.000Z$/),
        },
      });
    }).pipe(Effect.provide(withAuth({ admin: ADMIN }))),
  );

  it.effect("lists, gets and replays deliveries; a rejected one cannot be replayed", () =>
    Effect.gen(function* () {
      const fetch = yield* inProcessApi;
      yield* expectJson(fetch, "POST", "/api/secrets", 201, Secret, {
        ...admin,
        body: { name: "HOOK_TOKEN", value: "letmein" },
      });
      const automation = yield* expectJson(fetch, "POST", "/api/automations", 201, Automation, {
        ...admin,
        body: {
          name: "guarded",
          repo: "examples/hello-auto",
          dedupe: "none",
          trigger: { kind: "http", tokenSecret: "HOOK_TOKEN" },
        },
      });
      const rejected = yield* expectJson(fetch, "POST", `/hooks/${automation.id}`, 401, ErrorBody, {
        body: { n: 1 },
      });
      expect(rejected).toEqual({ error: "token required", code: "HookRejected" });
      const accepted = yield* expectJson(
        fetch,
        "POST",
        `/hooks/${automation.id}?token=letmein`,
        202,
        HookResponse,
        { body: { n: 2 } },
      );

      const listed = yield* expectJson(
        fetch,
        "GET",
        `/api/deliveries?automationId=${automation.id}`,
        200,
        Schema.Array(Delivery),
        admin,
      );
      expect(listed.map((delivery) => delivery.status).sort()).toEqual(["accepted", "rejected"]);
      const rejectedId = listed.find((delivery) => delivery.status === "rejected")?.id;
      yield* expectJson(
        fetch,
        "POST",
        `/api/deliveries/${rejectedId}/replay`,
        409,
        ErrorBody,
        admin,
      );

      const path = `/api/deliveries/${accepted.delivery.id}`;
      expect(yield* expectJson(fetch, "GET", path, 200, Delivery, admin)).toEqual(
        accepted.delivery,
      );
      const replayed = yield* expectJson(fetch, "POST", `${path}/replay`, 200, Delivery, admin);
      expect(replayed).toMatchObject({ status: "accepted", body: { n: 2 } });
      expect(replayed.runId).not.toBe(accepted.run?.id);
    }).pipe(Effect.provide(withAuth({ admin: ADMIN }))),
  );

  it.effect("stores a run's spans for its worker and serves them page by page", () =>
    Effect.gen(function* () {
      const fetch = yield* inProcessApi;
      const automation = yield* expectJson(fetch, "POST", "/api/automations", 201, Automation, {
        ...admin,
        body: { name: "traced", repo: "examples/hello-auto" },
      });
      yield* send(fetch, "POST", `/hooks/${automation.id}`, { body: {} });
      const claim = { body: { workerId: "w1", slots: 1 }, ...executor };
      const { runs } = yield* expectJson(
        fetch,
        "POST",
        "/api/executor/claim",
        200,
        ClaimResponse,
        claim,
      );
      const id = runs[0]?.run.id ?? "";
      const { runId: _runId, seq: _seq, attempt: _attempt, ...span } = testSpan(1, "a");
      const spans = [span, { ...span, spanId: "b" }];
      const path = `/api/executor/runs/${id}/spans`;
      const lease = { workerId: "w1", attempt: 1 };

      yield* expectJson(fetch, "POST", path, 401, ErrorBody, { body: { ...lease, spans } });
      yield* expectJson(fetch, "POST", path, 400, ErrorBody, {
        ...executor,
        body: { ...lease, spans: [{ ...span, durationMs: -1 }] },
      });
      yield* expectJson(fetch, "POST", path, 409, ErrorBody, {
        ...executor,
        body: { ...lease, attempt: 2, spans },
      });
      const stored = yield* send(fetch, "POST", path, { ...executor, body: { ...lease, spans } });
      expect([stored.status, JSON.parse(stored.text)]).toEqual([200, { lastSeq: 2 }]);

      const read = (query: string) =>
        expectJson(fetch, "GET", `/api/runs/${id}/spans${query}`, 200, RunSpanPage, admin);
      expect(yield* read("")).toEqual({
        spans: spans.map((each, index) => ({ runId: id, seq: index + 1, attempt: 1, ...each })),
        lastSeq: 2,
        done: false,
      });
      expect((yield* read("?after=1&limit=1")).spans.map((each) => each.spanId)).toEqual(["b"]);
      yield* expectJson(fetch, "GET", `/api/runs/${id}/spans?limit=501`, 400, ErrorBody, admin);
      yield* expectJson(fetch, "GET", `/api/runs/${id}/spans`, 401, ErrorBody);
    }).pipe(Effect.provide(withAuth({ admin: ADMIN, executor: EXECUTOR }))),
  );
});
