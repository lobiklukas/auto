import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { testCore } from "../core/testing.ts";
import { Automation } from "../domain/Automation.ts";
import { HookResponse } from "../domain/Delivery.ts";
import { apiPaths } from "../routes.ts";
import { ErrorBody } from "./respond.ts";
import { apiAuthLayer, inProcessApi } from "./testing.ts";

const ADMIN = "admin-token";

const post = (path: string, body: unknown, token: string | null = ADMIN) =>
  Effect.gen(function* () {
    const fetch = yield* inProcessApi;
    return yield* Effect.promise(async () => {
      const response = await fetch(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, json: await response.json() };
    });
  });

const decode = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, value: unknown) =>
  Schema.decodeUnknownSync(schema)(value);

describe("POST /api/automations/:id/runs", () => {
  it.effect("queues a manual run for the admin, deduplicated by the key given", () =>
    Effect.gen(function* () {
      const created = yield* post(apiPaths.automations(), {
        name: "hello",
        repo: "examples/hello-auto",
      });
      const automation = decode(Automation, created.json);
      const path = apiPaths.automationRuns(automation.id);
      const body = { event: { issue: "PAT-CM-C" }, dedupeKey: " sentry:1 " };

      const first = yield* post(path, body);
      expect(first.status).toBe(201);
      const queued = decode(HookResponse, first.json);
      expect(queued.delivery).toMatchObject({
        source: "manual",
        status: "accepted",
        event: { issue: "PAT-CM-C" },
        dedupeKey: "sentry:1",
      });
      const again = decode(HookResponse, (yield* post(path, body)).json);
      expect(again.run?.id).toBe(queued.run?.id);

      const unauthorized = yield* post(path, body, null);
      expect(unauthorized.status).toBe(401);
      const blankKey = yield* post(path, { event: {}, dedupeKey: " " });
      expect([blankKey.status, decode(ErrorBody, blankKey.json).code]).toEqual([
        400,
        "InvalidRequest",
      ]);
      const unknown = yield* post(apiPaths.automationRuns(`aut_${"0".repeat(26)}`), { event: {} });
      expect(unknown.status).toBe(404);
    }).pipe(Effect.provide(Layer.mergeAll(testCore(), apiAuthLayer({ admin: ADMIN })))),
  );
});
