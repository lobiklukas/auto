import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { TestClock } from "effect/testing";
import issueFixture from "./triggers/fixtures/sentry-issue.json" with { type: "json" };
import eventFixture from "./triggers/fixtures/sentry-latest-event.json" with { type: "json" };
import { SENTRY_API_TIMEOUT, SentryApi, SentryApiLive } from "./sentryApi.ts";

type Seen = { url: string; authorization: string | undefined };

/** A Sentry that answers each path from `routes` (404 otherwise) and records what it was asked. */
const stubSentry = (
  routes: Readonly<Record<string, { readonly status?: number; readonly body: unknown }>>,
  seen: Array<Seen> = [],
) =>
  SentryApiLive.pipe(
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request, url) => {
          seen.push({ url: url.toString(), authorization: request.headers["authorization"] });
          const route = routes[url.pathname];
          const response =
            route === undefined
              ? new Response(JSON.stringify({ detail: "Not found" }), { status: 404 })
              : new Response(JSON.stringify(route.body), { status: route.status ?? 200 });
          return Effect.succeed(HttpClientResponse.fromWeb(request, response));
        }),
      ),
    ),
  );

const request = {
  baseUrl: "https://sentry.example/",
  token: Redacted.make("sntrys_token"),
  issueId: "7904415565",
};

describe("SentryApi", () => {
  it.effect("decodes a recorded issue and its latest event", () => {
    const seen: Array<Seen> = [];
    return Effect.gen(function* () {
      const api = yield* SentryApi;
      expect(yield* api.getIssue(request)).toEqual({
        id: "7904415565",
        shortId: "PAT-CM-C",
        title: "Error: database error; statement and values withheld",
        culprit: "GET /api/v2/app-map-recorder-webapp/rest/v1/recordings/:id",
        permalink: "https://example.sentry.io/issues/7904415565/",
        level: "error",
        project: "pat-cm",
        count: 178,
      });
      const event = yield* api.getLatestEvent(request);
      // The stored event has no environment or level field: they come from its tags.
      expect(event).toMatchObject({
        environment: "ci",
        release: "ed5e9f4a1e6847ab73f5bb02af0ca7b0241d3784",
        level: "error",
        unhandled: true,
      });
      expect(event.tags).toMatchObject({ branch: "MOB-00000-new-pat", service: "context-manager" });
      expect(seen).toEqual([
        {
          url: "https://sentry.example/api/0/issues/7904415565/",
          authorization: "Bearer sntrys_token",
        },
        {
          url: "https://sentry.example/api/0/issues/7904415565/events/latest/",
          authorization: "Bearer sntrys_token",
        },
      ]);
    }).pipe(
      Effect.provide(
        stubSentry(
          {
            "/api/0/issues/7904415565/": { body: issueFixture },
            "/api/0/issues/7904415565/events/latest/": { body: eventFixture },
          },
          seen,
        ),
      ),
    );
  });

  it.effect("reads handled events and a numeric count", () =>
    Effect.gen(function* () {
      const api = yield* SentryApi;
      expect((yield* api.getIssue(request)).count).toBe(3);
      expect(yield* api.getLatestEvent(request)).toEqual({
        environment: "prod",
        release: null,
        level: "warning",
        tags: { level: "warning" },
        unhandled: false,
      });
    }).pipe(
      Effect.provide(
        stubSentry({
          "/api/0/issues/7904415565/": { body: { ...issueFixture, count: 3 } },
          "/api/0/issues/7904415565/events/latest/": {
            body: {
              environment: "prod",
              release: null,
              tags: [{ key: "level", value: "warning" }],
              entries: [
                { type: "exception", data: { values: [{ mechanism: { handled: true } }] } },
                { type: "breadcrumbs", data: { values: [] } },
              ],
            },
          },
        }),
      ),
    ),
  );

  it.effect("fails with the status Sentry answered, or with what did not decode", () =>
    Effect.gen(function* () {
      const api = yield* SentryApi;
      const missing = yield* Effect.flip(api.getIssue({ ...request, issueId: "1" }));
      expect(missing).toMatchObject({
        _tag: "SentryApiError",
        message: "Sentry answered 404 for /issues/1/",
      });
      const garbled = yield* Effect.flip(api.getIssue(request));
      expect(garbled.message).toMatch(/^unexpected answer from Sentry for \/issues\/7904415565\//);
    }).pipe(
      Effect.provide(stubSentry({ "/api/0/issues/7904415565/": { body: { id: 7904415565 } } })),
    ),
  );

  it.effect("gives up on a Sentry that does not answer", () =>
    Effect.gen(function* () {
      const api = yield* SentryApi;
      const fiber = yield* Effect.forkChild(Effect.flip(api.getIssue(request)));
      yield* TestClock.adjust(SENTRY_API_TIMEOUT);
      expect((yield* Fiber.join(fiber)).message).toBe(
        "Sentry did not answer /issues/7904415565/ within 10s",
      );
    }).pipe(
      Effect.provide(
        SentryApiLive.pipe(
          Layer.provide(
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make(() => Effect.never),
            ),
          ),
        ),
      ),
    ),
  );

  it.effect("tries a passing rate limit or outage again before failing", () => {
    const statuses = [429, 503];
    return Effect.gen(function* () {
      const api = yield* SentryApi;
      const fiber = yield* Effect.forkChild(api.getIssue(request));
      yield* TestClock.adjust("1 second");
      expect((yield* Fiber.join(fiber)).shortId).toBe("PAT-CM-C");
    }).pipe(
      Effect.provide(
        SentryApiLive.pipe(
          Layer.provide(
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) => {
                const status = statuses.shift() ?? 200;
                const body = status === 200 ? issueFixture : { detail: "try again" };
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    request,
                    new Response(JSON.stringify(body), { status }),
                  ),
                );
              }),
            ),
          ),
        ),
      ),
    );
  });

  it.effect(
    "fails with the status at once when Sentry asks to wait longer than the timeout allows",
    () =>
      Effect.gen(function* () {
        const api = yield* SentryApi;
        expect((yield* Effect.flip(api.getIssue(request))).message).toBe(
          "Sentry answered 429 for /issues/7904415565/",
        );
      }).pipe(
        Effect.provide(
          SentryApiLive.pipe(
            Layer.provide(
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make((request) =>
                  Effect.succeed(
                    HttpClientResponse.fromWeb(
                      request,
                      new Response(JSON.stringify({ detail: "slow down" }), {
                        status: 429,
                        headers: { "retry-after": "60" },
                      }),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
  );
});
