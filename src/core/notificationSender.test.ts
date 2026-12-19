import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Redacted, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { TestClock } from "effect/testing";
import { NotificationPayload } from "../domain/Notification.ts";
import {
  NOTIFICATION_TIMEOUT,
  NotificationSender,
  NotificationSenderLive,
  unavailableNotificationSender,
} from "./notificationSender.ts";

const WEBHOOK_URL = "https://hooks.slack.example/services/T/B/X";

/** Advances the TestClock in steps until `fiber` settles, yielding first so its sleeps are registered. */
const settle = <A, E>(fiber: Fiber.Fiber<A, E>) =>
  Effect.gen(function* () {
    for (let step = 0; step < 60 && fiber.pollUnsafe() === undefined; step += 1) {
      yield* Effect.yieldNow;
      yield* TestClock.adjust("1 second");
    }
  });

type Seen = {
  readonly method: string;
  readonly url: string;
  readonly contentType: string | undefined;
  readonly body: string;
};

/** A webhook endpoint that answers with `statuses` (200 once they run out) and records what it got. */
const stubWebhook = (statuses: ReadonlyArray<number> = [], seen: Array<Seen> = []) => {
  const remaining = [...statuses];
  return NotificationSenderLive.pipe(
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request, url) =>
          Effect.gen(function* () {
            const web = yield* HttpClientRequest.toWeb(request).pipe(Effect.orDie);
            const body = yield* Effect.promise(() => web.text());
            seen.push({
              method: request.method,
              url: url.toString(),
              contentType: request.headers["content-type"],
              body,
            });
            const status = remaining.shift() ?? 200;
            return HttpClientResponse.fromWeb(request, new Response("ok", { status }));
          }),
        ),
      ),
    ),
  );
};

/** A sender over an `HttpClient` that always fails with `reason`. */
const stubFailing = (
  reason: (request: HttpClientRequest.HttpClientRequest) => HttpClientError.HttpClientErrorReason,
) =>
  NotificationSenderLive.pipe(
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.fail(new HttpClientError.HttpClientError({ reason: reason(request) })),
        ),
      ),
    ),
  );

const payload = Schema.decodeUnknownSync(NotificationPayload)({
  text: `auto: hello failed — run_00000000000000000000000000: boom`,
  automation: { id: "aut_00000000000000000000000000", name: "hello" },
  run: {
    id: "run_00000000000000000000000000",
    status: "failed",
    exitCode: 1,
    error: "boom",
    result: { ok: false },
    attempt: 1,
    finishedAt: "2026-01-01T00:00:01.000Z",
  },
});

const send = { url: Redacted.make(WEBHOOK_URL), payload };

describe("NotificationSender", () => {
  it.effect("POSTs the JSON payload with its content type and resolves on 2xx", () => {
    const seen: Array<Seen> = [];
    return Effect.gen(function* () {
      const sender = yield* NotificationSender;
      expect(yield* sender.send(send)).toBeUndefined();
      expect(seen).toEqual([
        {
          method: "POST",
          url: WEBHOOK_URL,
          contentType: "application/json",
          body: JSON.stringify(payload),
        },
      ]);
    }).pipe(Effect.provide(stubWebhook([], seen)));
  });

  it.effect("fails with the status a non-2xx answer had", () =>
    Effect.gen(function* () {
      const sender = yield* NotificationSender;
      const fiber = yield* Effect.forkChild(Effect.flip(sender.send(send)));
      yield* settle(fiber);
      expect((yield* Fiber.join(fiber)).message).toBe("notification webhook answered 500");
    }).pipe(Effect.provide(stubWebhook([500, 500, 500]))),
  );

  it.effect("tries a passing transient failure again before sending", () => {
    const seen: Array<Seen> = [];
    return Effect.gen(function* () {
      const sender = yield* NotificationSender;
      const fiber = yield* Effect.forkChild(sender.send(send));
      yield* settle(fiber);
      yield* Fiber.join(fiber);
      expect(seen).toHaveLength(2);
    }).pipe(Effect.provide(stubWebhook([503], seen)));
  });

  it.effect("fails with only the reason tag when the connection fails, never the webhook URL", () =>
    Effect.gen(function* () {
      const sender = yield* NotificationSender;
      const fiber = yield* Effect.forkChild(Effect.flip(sender.send(send)));
      yield* settle(fiber);
      const error = yield* Fiber.join(fiber);
      expect(error.message).toBe("cannot reach the notification webhook (TransportError)");
      expect(error.message).not.toContain("hooks.slack.example");
      expect(error.message).not.toContain("/services/");
    }).pipe(
      Effect.provide(
        stubFailing(
          (request) =>
            new HttpClientError.TransportError({
              request,
              cause: new Error(`connect ECONNREFUSED ${WEBHOOK_URL}`),
            }),
        ),
      ),
    ),
  );

  it.effect("fails with only the reason tag for an invalid URL, never the webhook URL", () =>
    Effect.gen(function* () {
      const sender = yield* NotificationSender;
      const error = yield* Effect.flip(sender.send(send));
      expect(error.message).toBe("cannot reach the notification webhook (InvalidUrlError)");
      expect(error.message).not.toContain(WEBHOOK_URL);
    }).pipe(
      Effect.provide(
        stubFailing(
          (request) =>
            new HttpClientError.InvalidUrlError({
              request,
              cause: new Error(`invalid URL ${WEBHOOK_URL}`),
            }),
        ),
      ),
    ),
  );

  it.effect("gives up on a webhook that does not answer in time", () =>
    Effect.gen(function* () {
      const sender = yield* NotificationSender;
      const fiber = yield* Effect.forkChild(Effect.flip(sender.send(send)));
      yield* settle(fiber);
      expect((yield* Fiber.join(fiber)).message).toBe(
        "notification webhook did not answer within 10s",
      );
    }).pipe(
      Effect.provide(
        NotificationSenderLive.pipe(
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

  it.effect("fails every send without a sender configured", () =>
    Effect.gen(function* () {
      const sender = yield* NotificationSender;
      expect((yield* Effect.flip(sender.send(send))).message).toBe(
        "no notification sender in this environment",
      );
    }).pipe(Effect.provide(unavailableNotificationSender)),
  );
});
