import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import type { AutomationInput } from "../../domain/Automation.ts";
import type { SentryFilters } from "../../domain/Trigger.ts";
import { Automations } from "../automations.ts";
import { Deliveries } from "../deliveries.ts";
import { Runs } from "../runs.ts";
import { Secrets } from "../secrets.ts";
import { SentryApi, SentryApiError, type SentryRequest } from "../sentryApi.ts";
import { SecretStore } from "../stores.ts";
import { testCore } from "../testing.ts";
import eventAlert from "./fixtures/sentry-webhook-event-alert.json" with { type: "json" };
import issueCreated from "./fixtures/sentry-webhook-issue-created.json" with { type: "json" };
import type { HookRequest } from "./handler.ts";
import type { SentryEventFacts, SentryIssue } from "./sentryEvent.ts";
import { signSentryBody } from "./sentrySignature.ts";

const CLIENT_SECRET = "sentry-client-secret";

const issue: SentryIssue = {
  id: "7904415565",
  shortId: "PAT-CM-C",
  title: "Error: database error; statement and values withheld",
  culprit: "GET /api/v2/app-map-recorder-webapp/rest/v1/recordings/:id",
  permalink: "https://example.sentry.io/issues/7904415565/",
  level: "error",
  project: "pat-cm",
  count: 178,
};

const latestEvent: SentryEventFacts = {
  environment: "ci",
  release: "ed5e9f4",
  level: "error",
  tags: { branch: "MOB-00000-new-pat" },
  unhandled: true,
};

/** A Sentry that answers with `issue` and `latestEvent`, or fails while `outage` holds; it records each call. */
const fakeSentry = () => {
  const calls: Array<{ readonly method: string; readonly request: SentryRequest }> = [];
  const state = { outage: false };
  const answer =
    <A>(method: string, value: A) =>
    (request: SentryRequest) =>
      Effect.suspend(() => {
        calls.push({ method, request });
        return state.outage
          ? Effect.fail(
              new SentryApiError({ message: "Sentry answered 503 for /issues/7904415565/" }),
            )
          : Effect.succeed(value);
      });
  const layer = Layer.succeed(
    SentryApi,
    SentryApi.of({
      getIssue: answer("getIssue", issue),
      getLatestEvent: answer("getLatestEvent", latestEvent),
    }),
  );
  return { calls, state, layer };
};

/** An `issue.unresolved` webhook of the fixture's issue, with this substatus. */
const unresolved = (substatus: string) => ({
  ...issueCreated,
  action: "unresolved",
  data: { issue: { ...issueCreated.data.issue, substatus } },
});

const signed = (resource: string, body: unknown, secret = CLIENT_SECRET) =>
  Effect.gen(function* () {
    const rawBody = JSON.stringify(body);
    const request: HookRequest = {
      headers: {
        "content-type": "application/json",
        "sentry-hook-resource": resource,
        "sentry-hook-signature": yield* signSentryBody(secret, rawBody),
      },
      query: {},
      rawBody,
    };
    return request;
  });

const setup = (filters: Partial<SentryFilters> = {}, input: Partial<AutomationInput> = {}) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets;
    const clientSecret = yield* secrets.create({
      name: "SENTRY_CLIENT_SECRET",
      value: Redacted.make(CLIENT_SECRET),
    });
    const authToken = yield* secrets.create({
      name: "SENTRY_AUTH_TOKEN",
      value: Redacted.make("sntrys_token"),
    });
    const automation = yield* (yield* Automations).create({
      name: "sentry-fix",
      repo: "examples/hello-auto",
      trigger: {
        kind: "sentry",
        clientSecret: "SENTRY_CLIENT_SECRET",
        authToken: "SENTRY_AUTH_TOKEN",
        filters: { on: ["created"], ...filters },
      },
      ...input,
    });
    const deliveries = yield* Deliveries;
    const receive = (request: HookRequest) =>
      deliveries.receive({ automationId: automation.id, request });
    // Deleting a bound secret is refused, so a test removes it from the store, as a race would.
    const store = yield* SecretStore;
    const removeSecret = (which: "clientSecret" | "authToken") =>
      store.remove((which === "clientSecret" ? clientSecret : authToken).id);
    return { automation, deliveries, receive, secrets, removeSecret };
  });

describe("the sentry trigger", () => {
  it.effect("rejects a missing or wrong signature with 401 and stores no body", () => {
    const sentry = fakeSentry();
    return Effect.gen(function* () {
      const { deliveries, receive, secrets } = yield* setup();
      const unsigned = yield* signed("issue", issueCreated);
      const { "sentry-hook-signature": _, ...headers } = unsigned.headers;
      const missing = yield* Effect.flip(receive({ ...unsigned, headers }));
      expect(missing).toMatchObject({
        _tag: "HookRejected",
        message: "Sentry-Hook-Signature required",
      });
      const wrong = yield* Effect.flip(receive(yield* signed("issue", issueCreated, "other")));
      expect(wrong).toMatchObject({
        _tag: "HookRejected",
        message: "invalid Sentry-Hook-Signature",
      });
      const rejected = yield* deliveries.list({ status: "rejected" });
      expect(rejected).toHaveLength(2);
      expect(rejected.every((delivery) => delivery.body === null)).toBe(true);
      expect((yield* secrets.list()).map((secret) => secret.lastUsedAt)).toEqual([null, null]);
      expect(sentry.calls).toEqual([]);
    }).pipe(Effect.provide(testCore({ sentryApi: sentry.layer })));
  });

  it.effect(
    "answers a signed issue webhook pending, then queues one run with the normalized event",
    () => {
      const sentry = fakeSentry();
      return Effect.gen(function* () {
        const { deliveries, receive, secrets } = yield* setup();
        const response = yield* receive(yield* signed("issue", issueCreated));
        expect(response.run).toBeNull();
        expect(response.delivery).toMatchObject({
          source: "sentry",
          status: "pending",
          headers: { "sentry-hook-resource": "issue" },
        });

        const event = {
          source: "sentry",
          issueId: "7904415565",
          shortId: "PAT-CM-C",
          project: "pat-cm",
          url: "https://example.sentry.io/issues/7904415565/",
          environment: "ci",
          release: "ed5e9f4",
          tags: { branch: "MOB-00000-new-pat" },
          title: issue.title,
          culprit: issue.culprit,
          level: "error",
        };
        const evaluated = yield* deliveries.get(response.delivery.id);
        expect(evaluated).toMatchObject({
          status: "accepted",
          reason: null,
          event,
          dedupeKey: "sentry:7904415565",
        });
        const [run] = yield* (yield* Runs).list({});
        expect(run).toMatchObject({ id: evaluated.runId, event, dedupeKey: "sentry:7904415565" });
        expect(sentry.calls.map(({ method, request }) => [method, request.baseUrl])).toEqual([
          ["getIssue", "https://sentry.io"],
          ["getLatestEvent", "https://sentry.io"],
        ]);
        expect(sentry.calls.map(({ request }) => Redacted.value(request.token))).toEqual([
          "sntrys_token",
          "sntrys_token",
        ]);
        expect((yield* secrets.list()).every((secret) => secret.lastUsedAt !== null)).toBe(true);
      }).pipe(Effect.provide(testCore({ sentryApi: sentry.layer })));
    },
  );

  it.effect(
    "ignores other resources and actions, and the actions on leaves out, without asking Sentry",
    () => {
      const sentry = fakeSentry();
      return Effect.gen(function* () {
        const { deliveries, receive } = yield* setup();
        const requests = [
          yield* signed("installation", { action: "created", data: { installation: {} } }),
          yield* signed("issue", { ...issueCreated, action: "resolved" }),
          yield* signed("issue", unresolved("ongoing")),
          yield* signed("issue", unresolved("regressed")),
        ];
        for (const request of requests) yield* receive(request);
        const ignored = yield* deliveries.list({ status: "ignored" });
        expect(ignored.map((delivery) => delivery.reason).sort()).toEqual([
          'Sentry "installation" webhooks are not handled (only issue and event_alert)',
          'issue action "resolved" is not handled (only created and unresolved)',
          "issue unresolved with substatus ongoing is not a regression",
          "on: issue unresolved (regression) is not one of created",
        ]);
        expect(sentry.calls).toEqual([]);
      }).pipe(Effect.provide(testCore({ sentryApi: sentry.layer })));
    },
  );

  it.effect("ignores an issue a filter turns down, with the filter's reason", () => {
    const sentry = fakeSentry();
    return Effect.gen(function* () {
      const { deliveries, receive } = yield* setup({
        on: ["created", "regression"],
        projects: ["pat-*"],
        levels: ["fatal"],
      });
      const { delivery } = yield* receive(yield* signed("issue", unresolved("regressed")));
      expect(yield* deliveries.get(delivery.id)).toMatchObject({
        status: "ignored",
        reason: "levels: error is not one of fatal",
        runId: null,
      });
      expect(yield* (yield* Runs).list({})).toEqual([]);
    }).pipe(Effect.provide(testCore({ sentryApi: sentry.layer })));
  });

  it.effect("deduplicates repeated webhooks for one issue onto its run", () => {
    const sentry = fakeSentry();
    return Effect.gen(function* () {
      const { deliveries, receive } = yield* setup({ on: ["created", "regression"] });
      const first = yield* receive(yield* signed("issue", issueCreated));
      const again = yield* receive(yield* signed("issue", unresolved("regressed")));
      const runs = yield* (yield* Runs).list({});
      expect(runs).toHaveLength(1);
      expect(yield* deliveries.get(first.delivery.id)).toMatchObject({
        status: "accepted",
        reason: null,
      });
      expect(yield* deliveries.get(again.delivery.id)).toMatchObject({
        status: "accepted",
        reason: `duplicate of ${runs[0]?.id}`,
        runId: runs[0]?.id,
      });
    }).pipe(Effect.provide(testCore({ sentryApi: sentry.layer })));
  });

  it.effect("takes an alert's event inline and reads only the issue from Sentry", () => {
    const sentry = fakeSentry();
    return Effect.gen(function* () {
      const { deliveries, receive } = yield* setup({ environments: ["ci-v2"] });
      const { delivery } = yield* receive(yield* signed("event_alert", eventAlert));
      expect(yield* deliveries.get(delivery.id)).toMatchObject({
        status: "accepted",
        event: { environment: "ci-v2", shortId: "PAT-CM-C" },
      });
      expect(sentry.calls.map(({ method }) => method)).toEqual(["getIssue"]);
    }).pipe(Effect.provide(testCore({ sentryApi: sentry.layer })));
  });

  it.effect(
    "records a Sentry failure as failed, and a replay re-evaluates without a signature",
    () => {
      const sentry = fakeSentry();
      return Effect.gen(function* () {
        const { deliveries, receive } = yield* setup(
          {},
          {
            trigger: {
              kind: "sentry",
              clientSecret: "SENTRY_CLIENT_SECRET",
              authToken: "SENTRY_AUTH_TOKEN",
              baseUrl: "https://de.sentry.io",
              filters: { on: ["created"] },
            },
          },
        );
        sentry.state.outage = true;
        const { delivery } = yield* receive(yield* signed("issue", issueCreated));
        expect(yield* deliveries.get(delivery.id)).toMatchObject({
          status: "failed",
          reason: "Sentry answered 503 for /issues/7904415565/",
        });

        sentry.state.outage = false;
        const replayed = yield* deliveries.replay(delivery.id);
        expect(replayed).toMatchObject({ status: "pending", body: issueCreated });
        expect(yield* deliveries.get(replayed.id)).toMatchObject({
          status: "accepted",
          dedupeKey: "sentry:7904415565",
        });
        expect(sentry.calls.at(-1)?.request.baseUrl).toBe("https://de.sentry.io");
      }).pipe(Effect.provide(testCore({ sentryApi: sentry.layer })));
    },
  );

  it.effect("refuses an unsigned hook before reading the client secret", () => {
    const sentry = fakeSentry();
    return Effect.gen(function* () {
      const { receive, removeSecret } = yield* setup();
      yield* removeSecret("clientSecret");
      const request = yield* signed("issue", issueCreated);
      const { "sentry-hook-signature": _, ...headers } = request.headers;
      expect(yield* Effect.flip(receive({ ...request, headers }))).toMatchObject({
        _tag: "HookRejected",
      });
    }).pipe(Effect.provide(testCore({ sentryApi: sentry.layer })));
  });

  it.effect(
    "rejects a signed hook whose client secret no longer exists, as a server failure",
    () => {
      const sentry = fakeSentry();
      return Effect.gen(function* () {
        const { deliveries, receive, removeSecret } = yield* setup();
        yield* removeSecret("clientSecret");
        const failure = yield* Effect.flip(receive(yield* signed("issue", issueCreated)));
        expect(failure).toMatchObject({
          _tag: "TriggerFailed",
          message: "secret SENTRY_CLIENT_SECRET does not exist",
        });
        const [rejected] = yield* deliveries.list({});
        expect(rejected).toMatchObject({ status: "rejected", body: null });
        expect(rejected?.reason).toMatch(
          /^verification failed: secret SENTRY_CLIENT_SECRET does not exist \(body of \d+ bytes not stored\)$/,
        );
        expect(sentry.calls).toEqual([]);
      }).pipe(Effect.provide(testCore({ sentryApi: sentry.layer })));
    },
  );

  it.effect("fails a delivery whose API token no longer exists, without asking Sentry", () => {
    const sentry = fakeSentry();
    return Effect.gen(function* () {
      const { deliveries, receive, removeSecret } = yield* setup();
      yield* removeSecret("authToken");
      const { delivery } = yield* receive(yield* signed("issue", issueCreated));
      expect(yield* deliveries.get(delivery.id)).toMatchObject({
        status: "failed",
        reason: "secret SENTRY_AUTH_TOKEN does not exist",
      });
      expect(sentry.calls).toEqual([]);
    }).pipe(Effect.provide(testCore({ sentryApi: sentry.layer })));
  });

  it.effect("ignores a verified hook of a disabled automation", () => {
    const sentry = fakeSentry();
    return Effect.gen(function* () {
      const { receive } = yield* setup({}, { enabled: false });
      const response = yield* receive(yield* signed("issue", issueCreated));
      expect(response).toMatchObject({
        delivery: { status: "ignored", reason: "automation is disabled" },
        run: null,
      });
      const wrong = yield* Effect.flip(receive(yield* signed("issue", issueCreated, "other")));
      expect(wrong._tag).toBe("HookRejected");
      expect(sentry.calls).toEqual([]);
    }).pipe(Effect.provide(testCore({ sentryApi: sentry.layer })));
  });
});
