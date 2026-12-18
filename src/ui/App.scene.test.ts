import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Subscription } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { AutomationId } from "../domain/Ids.ts";
import { AppMessage, AppNoDeps, Logout } from "./App.ts";
import { AppRoute } from "./routes.ts";

const session = Subscription.keyOf("session");
const navLink = (name: string) => HtmlLocator.role("link", { name });

describe("App", () => {
  it.effect("marks the current page in the navigation", () =>
    Effect.gen(function* () {
      const secrets = yield* HtmlScene.make(AppNoDeps, { route: AppRoute.Secrets() });
      secrets
        .expect(navLink("Secrets"))
        .toHaveAttribute("aria-current", "page")
        .expect(navLink("Deliveries"))
        .toHaveAttributes({ href: "/deliveries", "aria-current": false });
      expect(secrets.subscriptions).toContain(session);
      const edit = yield* HtmlScene.make(AppNoDeps, {
        route: AppRoute.EditAutomation({
          params: { id: AutomationId.make("aut_00000000000000000000000000") },
        }),
      });
      edit.expect(navLink("Automations")).toHaveAttribute("aria-current", "page");
    }),
  );

  it.effect("stands the login page in for the page while the session is out, and logs out", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AppNoDeps, { route: AppRoute.Secrets() });
      s.subscription(session, AppMessage.ChangedSession({ signedOut: true }))
        .expect(HtmlLocator.role("navigation", { name: "Main" }))
        .toBeAbsent()
        .subscription(session, AppMessage.ChangedSession({ signedOut: false }))
        .click(HtmlLocator.role("button", { name: "Log out" }))
        .expectExact(Logout.make())
        .resolve(Logout, AppMessage.FailedLogout({ reason: "server down" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("server down")
        .click(HtmlLocator.role("button", { name: "Log out" }))
        .resolve(Logout, AppMessage.SucceededLogout())
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent()
        // The session reports the sign-out once, through its subscription.
        .subscription(session, AppMessage.ChangedSession({ signedOut: true }))
        .expect(HtmlLocator.role("button", { name: "Log out" }))
        .toBeAbsent();
    }),
  );
});
