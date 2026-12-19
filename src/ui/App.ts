/**
 * The root: the navigation, the page the route names, and the session. While
 * the API refuses the session (any admin call answered 401), the login page
 * stands in for the page; logging out drops the session cookie.
 */
import { Effect, Schema, Stream } from "effect";
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Alert } from "@/components/ui/alert";
import { Button, buttonClass } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { AutoClient } from "../client/AutoClient.ts";
import { AutomationFormPage } from "./pages/automations/AutomationFormPage.ts";
import { DeliveriesPage } from "./pages/deliveries/DeliveriesPage.ts";
import { LoginPage } from "./pages/LoginPage.ts";
import { OverviewPage } from "./pages/overview/OverviewPage.ts";
import { SecretsPage } from "./pages/secrets/SecretsPage.ts";
import { AppRoute } from "./routes.ts";
import { Session } from "./session/Session.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ChangedSession: { signedOut: Schema.Boolean },
  ClickedLogout: {},
  SucceededLogout: {},
  FailedLogout: { reason: Schema.String },
});
export type AppMessage = typeof AppMessage.Type;

/** Drops the session cookie and signs the session out, which the session subscription reports. */
export class Logout extends Command.Service<Logout>()("auto/Logout", { success: AppMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      const session = yield* Session;
      return () =>
        client.logout().pipe(
          Effect.andThen(session.setSignedOut(true)),
          Effect.match({
            onSuccess: () => AppMessage.SucceededLogout(),
            onFailure: (error) => AppMessage.FailedLogout({ reason: error.message }),
          }),
        );
    }),
  );
}

const NAV: ReadonlyArray<{
  readonly label: string;
  readonly href: string;
  readonly tags: ReadonlyArray<AppRoute["_tag"]>;
}> = [
  {
    label: "Automations",
    href: AppRoute.Overview.href(),
    tags: ["Overview", "NewAutomation", "EditAutomation"],
  },
  { label: "Deliveries", href: AppRoute.Deliveries.href(), tags: ["Deliveries"] },
  { label: "Secrets", href: AppRoute.Secrets.href(), tags: ["Secrets"] },
];

/** The auto mark: a run button, white tile on black. */
const Mark = (h: Html.H<AppMessage>) =>
  h.svg
    .attrs({ viewBox: "0 0 32 32", "aria-hidden": "true" })
    .class("size-[22px] shrink-0")
    .children(
      h.rect.attrs({ width: "32", height: "32", rx: "7", fill: "#ededed" }),
      h.path.attrs({
        d: "M12 9.8a1.2 1.2 0 0 1 1.8-1l9.2 6.2a1.2 1.2 0 0 1 0 2l-9.2 6.2a1.2 1.2 0 0 1-1.8-1z",
        fill: "#000",
      }),
      h.rect.attrs({ x: "7", y: "9", width: "2.4", height: "14", rx: "1.2", fill: "#000" }),
    );

// Keyed by the path alone: a page that keeps state in the search reads it from its route.
const pageOf = (h: Html.H<AppMessage>, route: AppRoute) =>
  AppRoute.match(route, {
    Overview: (page) => OverviewPage(h, { key: AppRoute.printPath(page), props: { route: page } }),
    NewAutomation: (page) =>
      AutomationFormPage(h, { key: AppRoute.printPath(page), props: { automationId: null } }),
    EditAutomation: (page) =>
      AutomationFormPage(h, {
        key: AppRoute.printPath(page),
        props: { automationId: page.params.id },
      }),
    Secrets: (page) => SecretsPage(h, { key: AppRoute.printPath(page) }),
    Deliveries: (page) =>
      DeliveriesPage(h, { key: AppRoute.printPath(page), props: { route: page } }),
    NotFound: () =>
      h.section.class("flex flex-col items-start gap-3 py-16").children(
        h.p.class("font-mono text-xs text-faint").children("404"),
        h.h2.class("text-2xl font-semibold tracking-[-0.02em]").children("Page not found"),
        h.p
          .class("text-sm text-muted-foreground")
          .children("Nothing lives at this address. The dashboard's pages are in the tabs above."),
        h.a
          .class(buttonClass({ variant: "outline", size: "sm" }))
          .attr("href", AppRoute.Overview.href())
          .children(Icon(h, "arrowLeft"), "Back to the automations"),
      ),
  });

const AppDef = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({
    route: AppRoute,
    signedOut: Schema.Boolean,
    logoutError: Schema.NullOr(Schema.String),
  }),
  message: AppMessage,
});

/** The root as defined, requiring its Logout Command. Tests resolve it by hand. */
export const AppNoDeps = AppDef.make({
  init: ($) => ({ route: $.props.route, signedOut: false, logoutError: null }),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route }),
    ChangedSession: ($, { signedOut }) => $.evolve({ signedOut, logoutError: null }),
    ClickedLogout: ($) => $.evolve({ logoutError: null }).run(Logout.make()),
    SucceededLogout: ($) => $.model,
    FailedLogout: ($, { reason }) => $.evolve({ logoutError: reason }),
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    Subscription.make(
      "session",
      Stream.unwrap(
        Effect.gen(function* () {
          const session = yield* Session;
          return session.signedOut.pipe(
            Stream.map((signedOut) => AppMessage.ChangedSession({ signedOut })),
          );
        }),
      ),
    ),
  ],
  head: () => [Head.titleTemplate((title) => `${title} · auto`)],
  view: (h, model) =>
    h.div.class("flex min-h-dvh flex-col").children(
      h.header.class("sticky top-0 z-20 border-b border-border bg-background").children(
        h.div
          .class("mx-auto flex h-14 w-full max-w-[1200px] items-center gap-4 px-4 sm:gap-6 sm:px-6")
          .children(
            h.a
              .attr("href", AppRoute.Overview.href())
              .class(
                "-ml-1 flex shrink-0 items-center gap-2.5 rounded-md px-1 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring",
              )
              .children(
                Mark(h),
                h.h1.class("text-[15px] font-semibold tracking-[-0.02em]").children("auto"),
              ),
            !model.signedOut &&
              h.nav
                .attr("aria-label", "Main")
                .class("-mb-px flex h-14 min-w-0 flex-1 self-end overflow-x-auto")
                .children(
                  h.ul.class("flex h-full items-stretch").children(
                    NAV.map((item) => {
                      const current = item.tags.includes(model.route._tag);
                      return h.li
                        .key(item.label)
                        .class("flex")
                        .children(
                          h.a
                            .attr("href", item.href)
                            .attr("aria-current", current ? "page" : undefined)
                            .class(
                              "relative flex items-center px-2.5 text-sm whitespace-nowrap outline-none transition-colors duration-150 after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:rounded-full focus-visible:text-foreground focus-visible:after:bg-ring sm:px-3 sm:after:inset-x-3",
                              current
                                ? "text-foreground after:bg-foreground"
                                : "text-muted-foreground hover:text-foreground",
                            )
                            .children(item.label),
                        );
                    }),
                  ),
                ),
            !model.signedOut &&
              Button(h, {
                variant: "ghost",
                size: "sm",
                props: { type: "button", disabled: h.isRunning(Logout) },
                onPress: AppMessage.ClickedLogout(),
              })
                .class("ml-auto max-sm:px-2")
                .children(Icon(h, "logOut"), h.span.class("max-sm:sr-only").children("Log out")),
          ),
      ),
      h.main
        .class(
          "mx-auto flex w-full max-w-[1200px] flex-1 flex-col gap-6 px-4 py-8 sm:px-6 sm:py-10",
        )
        .children(
          model.logoutError !== null && Alert(h).children(model.logoutError),
          model.signedOut ? LoginPage(h, {}) : pageOf(h, model.route),
        ),
    ),
});

/** The root with its Logout Command; the entry provides `AutoClient`, `Session` and the Router. */
export const App = AppNoDeps.pipe(Component.provide(Logout.layer));
