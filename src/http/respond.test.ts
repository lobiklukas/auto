import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Schema } from "effect";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import { json, OkBody } from "./respond.ts";

const bodyText = (response: HttpServerResponse.HttpServerResponse): string =>
  response.body._tag === "Uint8Array" ? new TextDecoder().decode(response.body.body) : "";

describe("json", () => {
  it.effect("encodes the body with its schema, so fields the schema does not name stay home", () =>
    Effect.gen(function* () {
      const stored = { ok: true, ciphertext: "c2VjcmV0" };
      const response = yield* json(OkBody, stored, 201);
      expect(response.status).toBe(201);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(JSON.parse(bodyText(response))).toEqual({ ok: true });
    }),
  );

  it.effect("dies on a body its schema cannot encode", () =>
    Effect.gen(function* () {
      const Positive = Schema.Struct({ n: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))) });
      const exit = yield* Effect.exit(json(Positive, { n: -1 }));
      expect(Exit.hasDies(exit)).toBe(true);
    }),
  );
});
