import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Subscription } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { AutomationId } from "../domain/Ids.ts";
import { testAutomation, testRun } from "../domain/testing.ts";
import { AppMessage, AppNoDeps, Logout } from "./App.ts";
import { AppRoute } from "./routes.ts";

const session = Subscription.keyOf("session");
const mainNav = HtmlLocator.role("navigation", { name: "Main" });
/** A link of the sidebar's main navigation (the breadcrumb's current page is a link too). */
const navLink = (name: string) => Locator.inside(mainNav, HtmlLocator.role("link", { name }));
const link = (name: string) => HtmlLocator.role("link", { name });
const automation = testAutomation();

/** The shell past its two loads: every automation (for the sidebar) and the newest runs. */
const shell = (route: AppRoute, runs = [testRun({ status: "running" })]) =>
  Effect.map(HtmlScene.make(AppNoDeps, { route }), (s) =>
    s.loaded("automations", [automation]).loaded("runs", runs).loaded("viewer", { kind: "token" }),
  );

describe("App", () => {
  it.effect("marks the current page in the navigation", () =>
    Effect.gen(function* () {
      const secrets = yield* shell(AppRoute.Secrets());
      secrets
        .expect(navLink("Secrets"))
        .toHaveAttribute("aria-current", "page")
        .expect(navLink("Deliveries"))
        .toHaveAttributes({ href: "/deliveries", "aria-current": false })
        .expect(navLink("Runs"))
        .toHaveAttribute("href", "/runs");
      expect(secrets.subscriptions).toContain(session);
      const edit = yield* shell(
        AppRoute.EditAutomation({
          params: { id: AutomationId.make("aut_00000000000000000000000000") },
        }),
      );
      edit.expect(navLink("Automations")).toHaveAttribute("aria-current", "page");
    }),
  );

  it.effect("lists every automation in the sidebar, linked to its page", () =>
    Effect.gen(function* () {
      const s = yield* shell(AppRoute.Overview());
      s.expect(HtmlLocator.role("list", { name: "Automation list" }))
        .toExist()
        .expect(link(automation.name))
        .toHaveAttribute("href", `/automations/${automation.id}`)
        .expect(link("New automation"))
        .toHaveAttribute("href", "/automations/new");
    }),
  );

  it.effect("stands the login page in for the shell while the session is out, and logs out", () =>
    Effect.gen(function* () {
      const s = yield* shell(AppRoute.Secrets());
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
