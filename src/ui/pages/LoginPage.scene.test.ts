import { describe, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { EmailSignInLink, Login, LoginMessage, LoginPageNoDeps, SignInWith } from "./LoginPage.ts";

const token = HtmlLocator.label("Admin token");
const logIn = HtmlLocator.role("button", { name: "Log in" });

describe("LoginPage", () => {
  it.effect("asks for a token, sends it hidden, and shows a refusal", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LoginPageNoDeps, { error: null });
      s.loaded("methods", { methods: [] })
        .expect(token)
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

  it.effect("offers the server's ways to sign in, and the token on request", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LoginPageNoDeps, { error: "not_invited" });
      s.loaded("methods", { methods: ["github", "email"] })
        .expect(HtmlLocator.role("alert"))
        .toHaveText("That address has no invitation. Ask an owner or admin of this server for one.")
        .expect(HtmlLocator.role("button", { name: "Continue with Google" }))
        .toBeAbsent()
        .expect(token)
        .toBeAbsent()
        .click(HtmlLocator.role("button", { name: "Continue with GitHub" }))
        .expectExact(SignInWith.make({ provider: "github" }))
        .resolve(SignInWith, LoginMessage.FailedSignIn({ reason: "server down" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("server down")
        .type(HtmlLocator.label("Email"), "ada")
        .click(HtmlLocator.role("button", { name: "Email me a sign-in link" }))
        .expectNone()
        .expect(Locator.text("Enter an email address."))
        .toExist()
        .type(HtmlLocator.label("Email"), " Ada@Example.com")
        .click(HtmlLocator.role("button", { name: "Email me a sign-in link" }))
        .expectExact(EmailSignInLink.make({ email: "ada@example.com" }))
        .resolve(EmailSignInLink, LoginMessage.SentLink({ email: "ada@example.com" }))
        .expect(HtmlLocator.role("status"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Use the admin token" }))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(token)
        .toExist();
    }),
  );
});
