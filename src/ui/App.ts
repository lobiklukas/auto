/**
 * The root: the navigation, the page the route names, and the session. While
 * the API refuses the session (any admin call answered 401), the login page
 * stands in for the page; logging out drops the session cookie.
 */
import { Effect, Schema, Stream } from "effect";
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import { AutoClient } from "../client/AutoClient.ts";
import { AutomationFormPage } from "./pages/automations/AutomationFormPage.ts";
import { DeliveriesPage } from "./pages/deliveries/DeliveriesPage.ts";
import { LoginPage } from "./pages/LoginPage.ts";
import { OverviewPage } from "./pages/overview/OverviewPage.ts";
import { SecretsPage } from "./pages/secrets/SecretsPage.ts";
import { AppRoute } from "./routes.ts";
import { Session } from "./session/Session.ts";

const AppNavigation = Router.navigable(AppRoute);

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ChangedSession: { signedOut: Schema.Boolean },
  ClickedLogout: {},
  FailedLogout: { reason: Schema.String },
  SavedAutomation: {},
});
export type AppMessage = typeof AppMessage.Type;

/** Drops the session cookie; the session then reports the sign-out. */
export class Logout extends Command.Service<Logout>()("auto/Logout", { success: AppMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      const session = yield* Session;
      return () =>
        client.logout().pipe(
          Effect.andThen(session.setSignedOut(true)),
          Effect.as(AppMessage.ChangedSession({ signedOut: true })),
          Effect.catch((error) =>
            Effect.succeed(AppMessage.FailedLogout({ reason: error.message })),
          ),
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

const pageOf = (h: Html.H<AppMessage>, route: AppRoute) =>
  AppRoute.match(route, {
    Overview: (overview) =>
      OverviewPage(h, {
        key: AppRoute.print(overview),
        props: { initialRunId: overview.search.run ?? null },
      }),
    NewAutomation: (page) =>
      AutomationFormPage(h, {
        key: AppRoute.printPath(page),
        props: { automationId: null },
        onEmit: { Saved: () => AppMessage.SavedAutomation() },
      }),
    EditAutomation: (page) =>
      AutomationFormPage(h, {
        key: AppRoute.printPath(page),
        props: { automationId: page.params.id },
        onEmit: { Saved: () => AppMessage.SavedAutomation() },
      }),
    Secrets: (page) => SecretsPage(h, { key: AppRoute.printPath(page) }),
    Deliveries: (page) =>
      DeliveriesPage(h, {
        key: AppRoute.print(page),
        props: { automationId: page.search.automation ?? null },
      }),
    NotFound: () =>
      h.section
        .class("flex flex-col gap-2")
        .children(
          h.h2.class("text-lg font-medium").children("Page not found"),
          h.a
            .class("text-sm underline")
            .attr("href", AppRoute.Overview.href())
            .children("Back to the automations"),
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
    FailedLogout: ($, { reason }) => $.evolve({ logoutError: reason }),
    SavedAutomation: ($) => $.run(AppNavigation.Overview.push().pipe(Command.asNoop)),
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
    h.div.class("mx-auto flex min-h-screen max-w-6xl flex-col gap-8 px-6 py-10").children(
      h.header.class("flex flex-wrap items-end justify-between gap-4").children(
        h.div
          .class("flex flex-col gap-2")
          .children(
            h.p
              .class("font-mono text-xs uppercase tracking-[0.2em] text-muted-foreground")
              .children("automation orchestrator"),
            h.h1.class("text-3xl font-semibold tracking-tight").children("auto"),
          ),
        !model.signedOut &&
          h.div.class("flex flex-wrap items-center gap-4").children(
            h.nav.attr("aria-label", "Main").children(
              h.ul.class("flex gap-4 text-sm").children(
                NAV.map((item) => {
                  const current = item.tags.includes(model.route._tag);
                  return h.li.key(item.label).children(
                    h.a
                      .attr("href", item.href)
                      .attr("aria-current", current ? "page" : undefined)
                      .class(
                        current
                          ? "font-medium text-foreground underline underline-offset-4"
                          : "text-muted-foreground hover:text-foreground",
                      )
                      .children(item.label),
                  );
                }),
              ),
            ),
            Button(h, {
              variant: "ghost",
              size: "sm",
              props: { type: "button", disabled: h.isRunning(Logout) },
              onPress: AppMessage.ClickedLogout(),
            }).children("Log out"),
          ),
      ),
      model.logoutError !== null &&
        h.p.attr("role", "alert").class("text-sm text-destructive").children(model.logoutError),
      h.main.children(model.signedOut ? LoginPage(h, {}) : pageOf(h, model.route)),
    ),
});

/** The root with its Logout Command; the entry provides `AutoClient`, `Session` and the Router. */
export const App = AppNoDeps.pipe(Component.provide(Logout.layer));
