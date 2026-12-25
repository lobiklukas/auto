import { describe, expect, it } from "@effect/vitest";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { endsSession } from "./Session.ts";

const answer = (url: string, status: number) =>
  HttpClientResponse.fromWeb(HttpClientRequest.get(url), new Response(null, { status }));

describe("endsSession", () => {
  it("is an admin API call answered 401, not a hook's or the login's", () => {
    expect(endsSession(answer("/api/automations", 401))).toBe(true);
    expect(endsSession(answer("http://auto.test/api/runs?limit=5", 401))).toBe(true);
    expect(endsSession(answer("/api/automations", 403))).toBe(false);
    expect(endsSession(answer("/api/session", 401))).toBe(false);
    expect(endsSession(answer("/api/auth/sign-in/social", 401))).toBe(false);
    expect(endsSession(answer("/hooks/aut_00000000000000000000000000", 401))).toBe(false);
  });
});
