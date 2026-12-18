import { describe, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Login, LoginMessage, LoginPageNoDeps } from "./LoginPage.ts";

const token = HtmlLocator.label("Admin token");
const logIn = HtmlLocator.role("button", { name: "Log in" });

describe("LoginPage", () => {
  it.effect("asks for a token, sends it hidden, and shows a refusal", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LoginPageNoDeps, {});
      s.expect(token)
        .toHaveAttribute("type", "password")
        .click(logIn)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Enter the admin token.")
        .expectNone()
        .type(token, "wrong")
        .click(logIn)
        .expectExact(Login.make({ token: Redacted.make("wrong") }))
        .resolve(Login, LoginMessage.FailedLogin({ reason: "That token is not the admin token." }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("That token is not the admin token.")
        .expect(token)
        .toHaveAttribute("aria-invalid", "true")
        .type(token, "admin")
        .click(logIn)
        .expectExact(Login.make({ token: Redacted.make("admin") }))
        .resolve(Login, LoginMessage.SucceededLogin())
        .expect(token)
        .toHaveValue("");
    }),
  );
});
