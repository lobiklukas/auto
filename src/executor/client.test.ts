import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Option, Redacted, Ref } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { TestClock } from "effect/testing";
import { RunId } from "../domain/Ids.ts";
import { ExecutorClient, ExecutorClientLive } from "./client.ts";
import { ExecutorSettings } from "./settings.ts";
import { testSettings } from "./testing.ts";

type Sent = { readonly url: string; readonly auth: string | undefined; readonly body: unknown };

/** `ExecutorClientLive` over an HTTP client that records each request and answers with `reply`. */
const clientOver = (reply: (url: string) => Effect.Effect<Response>) =>
  Effect.gen(function* () {
    const sent = yield* Ref.make<ReadonlyArray<Sent>>([]);
    const http = HttpClient.make((request, url) =>
      Effect.gen(function* () {
        const body =
          request.body._tag === "Uint8Array"
            ? JSON.parse(new TextDecoder().decode(request.body.body))
            : undefined;
        yield* Ref.update(sent, (all) => [
          ...all,
          { url: url.toString(), auth: request.headers["authorization"], body },
        ]);
        return HttpClientResponse.fromWeb(request, yield* reply(url.toString()));
      }),
    );
    const settings = testSettings("/tmp", {
      executorToken: Option.some(Redacted.make("exec-token")),
    });
    const layer = ExecutorClientLive.pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
      Layer.provide(Layer.succeed(ExecutorSettings, ExecutorSettings.of(settings))),
    );
    return { layer, sent: Ref.get(sent), settings };
  });

const json = (body: unknown, status = 200) =>
  Effect.succeed(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );

const RUN_ID = RunId.make("run_0000000000000000000000000a");

describe("ExecutorClientLive", () => {
  it.effect("posts schema-encoded bodies with the bearer token", () =>
    Effect.gen(function* () {
      const { layer, sent, settings } = yield* clientOver(() => json({ lastSeq: 3 }));
      const client = yield* ExecutorClient.pipe(Effect.provide(layer));
      const reply = yield* client.appendLogs(RUN_ID, [{ stream: "stdout", text: "hi\n" }]);
      expect(reply).toEqual({ lastSeq: 3 });
      expect(yield* sent).toEqual([
        {
          url: `${settings.apiUrl}/api/executor/runs/${RUN_ID}/logs`,
          auth: "Bearer exec-token",
          body: { workerId: settings.workerId, chunks: [{ stream: "stdout", text: "hi\n" }] },
        },
      ]);
    }),
  );

  it.effect("reads a 409 as a lost lease and another error status as a client error", () =>
    Effect.gen(function* () {
      const lost = yield* clientOver(() => json({ error: "not yours", code: "LeaseLost" }, 409));
      const lease = yield* ExecutorClient.pipe(
        Effect.flatMap((client) => client.heartbeat(RUN_ID)),
        Effect.flip,
        Effect.provide(lost.layer),
      );
      expect(lease._tag).toBe("LeaseLost");

      const broken = yield* clientOver(() => json({ error: "boom", code: "RunStorageError" }, 500));
      const error = yield* ExecutorClient.pipe(
        Effect.flatMap((client) => client.claim(1)),
        Effect.flip,
        Effect.provide(broken.layer),
      );
      expect(error.message).toBe("/api/executor/claim: HTTP 500: boom");
    }),
  );

  it.effect("fails a call the server never answers once the request timeout passes", () =>
    Effect.gen(function* () {
      const { layer } = yield* clientOver(() => Effect.never);
      const client = yield* ExecutorClient.pipe(Effect.provide(layer));
      const fiber = yield* client.claim(1).pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("5 seconds");
      const error = yield* Fiber.join(fiber);
      expect(error._tag).toBe("ExecutorClientError");
      expect(error.message).toBe("/api/executor/claim: no response within 5s");
    }),
  );
});
