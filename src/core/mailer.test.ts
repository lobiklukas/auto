import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { InvitationId } from "../domain/Ids.ts";
import { invitationEmail } from "./emails.ts";
import { Mailer, resendMailer } from "./mailer.ts";

const email = invitationEmail(
  {
    id: InvitationId.make(`inv_${"0".repeat(26)}`),
    email: "ada@example.com",
    role: "member",
    invitedBy: 'Eve\r\nBcc: x <a href="https://evil.example">',
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-01-08T00:00:00.000Z",
  },
  "https://auto.example.com/",
);

/** Resend, answering `status`; `seen` collects its requests. */
const resend = (status: number, seen: Array<unknown> = []) =>
  resendMailer({ apiKey: Redacted.make("re_secret"), from: "auto <auto@example.com>" }).pipe(
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request, url) =>
          Effect.gen(function* () {
            const web = yield* HttpClientRequest.toWeb(request).pipe(Effect.orDie);
            const body: unknown = yield* Effect.promise(() => web.json());
            seen.push({ url: url.href, authorization: request.headers["authorization"], body });
            return HttpClientResponse.fromWeb(request, new Response("{}", { status }));
          }),
        ),
      ),
    ),
  );

describe("Mailer", () => {
  it.effect("sends an email through Resend", () =>
    Effect.gen(function* () {
      const seen: Array<unknown> = [];
      yield* Effect.flatMap(Mailer, (mailer) => mailer.send(email)).pipe(
        Effect.provide(resend(200, seen)),
      );
      expect(seen).toMatchObject([
        {
          url: "https://api.resend.com/emails",
          authorization: "Bearer re_secret",
          body: { from: "auto <auto@example.com>", to: ["ada@example.com"] },
        },
      ]);
    }),
  );

  it.effect("reports a refusal by its status only", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flatMap(Mailer, (mailer) => mailer.send(email)).pipe(
        Effect.provide(resend(403)),
        Effect.flip,
      );
      expect(error.message).toBe("Resend answered 403");
    }),
  );

  it("keeps an inviter's name from adding headers or markup", () => {
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.html).not.toContain('<a href="https://evil.example">');
  });
});
