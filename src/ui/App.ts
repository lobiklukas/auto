/**
 * The root: the sidebar shell (navigation, every automation with its last
 * run's status, the session), the page the route names, and the toasts.
 * While the API refuses the session (any admin call answered 401), the login
 * page stands in for the shell; logging out drops the session cookie.
 */
import { Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { runStatusLook, StatusDot } from "@/components/status";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  SidebarWrapper,
} from "@/components/ui/sidebar";
import { Toaster, ToastProvider } from "@/components/ui/sonner";
import { Icon, type IconData } from "@/lib/icon";
import {
  ActivityIcon,
  CirclePauseIcon,
  InboxIcon,
  KeyIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  PlusIcon,
  UserIcon,
  WorkflowIcon,
} from "@/lib/icons";
import { shortId } from "@/lib/format";
import { AutoClient } from "../client/AutoClient.ts";
import type { Automation } from "../domain/Automation.ts";
import type { Run } from "../domain/Run.ts";
import type { Viewer } from "../domain/Team.ts";
import { ListAutomations } from "./automations/ListAutomations.ts";
import { AutomationFormPage } from "./pages/automations/AutomationFormPage.ts";
import { AutomationPage } from "./pages/automations/AutomationPage.ts";
import { AutomationsPage } from "./pages/automations/AutomationsPage.ts";
import { DeliveriesPage } from "./pages/deliveries/DeliveriesPage.ts";
import { LoginPage } from "./pages/LoginPage.ts";
import { OverviewPage } from "./pages/overview/OverviewPage.ts";
import { RunPage } from "./pages/runs/RunPage.ts";
import { RunsPage } from "./pages/runs/RunsPage.ts";
import { SecretsPage } from "./pages/secrets/SecretsPage.ts";
import { TeamPage } from "./pages/team/TeamPage.ts";
import { AppRoute } from "./routes.ts";
import { ListRuns } from "./runs/ListRuns.ts";
import { Session } from "./session/Session.ts";
import { GetViewer } from "./team/queries.ts";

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

type H = Html.H<AppMessage>;
type Tag = AppRoute["_tag"];

const NAV: ReadonlyArray<{
  readonly label: string;
  readonly href: string;
  readonly icon: IconData;
  readonly tags: ReadonlyArray<Tag>;
}> = [
  {
    label: "Overview",
    href: AppRoute.Overview.href(),
    icon: LayoutDashboardIcon,
    tags: ["Overview"],
  },
  {
    label: "Automations",
    href: AppRoute.Automations.href(),
    icon: WorkflowIcon,
    tags: ["Automations", "NewAutomation", "Automation", "EditAutomation"],
  },
  { label: "Runs", href: AppRoute.Runs.href(), icon: ActivityIcon, tags: ["Runs", "Run"] },
  { label: "Deliveries", href: AppRoute.Deliveries.href(), icon: InboxIcon, tags: ["Deliveries"] },
  { label: "Secrets", href: AppRoute.Secrets.href(), icon: KeyIcon, tags: ["Secrets"] },
  { label: "Team", href: AppRoute.Team.href(), icon: UserIcon, tags: ["Team"] },
];

// Keyed by the path alone: a page that keeps state in the search reads it from its route.
const pageOf = (h: H, route: AppRoute) =>
  AppRoute.match(route, {
    Overview: (page) => OverviewPage(h, { key: AppRoute.printPath(page) }),
    Automations: (page) => AutomationsPage(h, { key: AppRoute.printPath(page) }),
    NewAutomation: (page) =>
      AutomationFormPage(h, { key: AppRoute.printPath(page), props: { automationId: null } }),
    Automation: (page) =>
      AutomationPage(h, { key: AppRoute.printPath(page), props: { id: page.params.id } }),
    EditAutomation: (page) =>
      AutomationFormPage(h, {
        key: AppRoute.printPath(page),
        props: { automationId: page.params.id },
      }),
    Runs: (page) => RunsPage(h, { key: AppRoute.printPath(page), props: { route: page } }),
    Run: (page) => RunPage(h, { key: AppRoute.printPath(page), props: { id: page.params.id } }),
    Secrets: (page) => SecretsPage(h, { key: AppRoute.printPath(page) }),
    Team: (page) => TeamPage(h, { key: AppRoute.printPath(page) }),
    Deliveries: (page) =>
      DeliveriesPage(h, { key: AppRoute.printPath(page), props: { route: page } }),
    NotFound: () =>
      h.section
        .class("flex flex-col items-start gap-3 py-16")
        .children(
          h.p.class("font-mono text-xs text-faint").children("404"),
          h.h1.class("text-2xl font-semibold tracking-[-0.02em]").children("Page not found"),
          h.p
            .class("text-sm text-muted-foreground")
            .children("Nothing lives at this address. The pages are in the sidebar."),
          h.a
            .class("text-sm text-foreground underline underline-offset-4")
            .attr("href", AppRoute.Overview.href())
            .children("Go to the overview"),
        ),
  });

/** The auto mark: a run button, white tile on black. */
const Mark = (h: H) =>
  h.svg
    .attrs({ viewBox: "0 0 32 32", "aria-hidden": "true" })
    .class("size-6 shrink-0")
    .children(
      h.rect.attrs({ width: "32", height: "32", rx: "7", fill: "#ededed" }),
      h.path.attrs({
        d: "M12 9.8a1.2 1.2 0 0 1 1.8-1l9.2 6.2a1.2 1.2 0 0 1 0 2l-9.2 6.2a1.2 1.2 0 0 1-1.8-1z",
        fill: "#000",
      }),
      h.rect.attrs({ x: "7", y: "9", width: "2.4", height: "14", rx: "1.2", fill: "#000" }),
    );

type Crumb = { readonly label: string; readonly href?: string };

/** Where the page sits: the section, then the item, for the header's breadcrumb. */
const crumbsOf = (route: AppRoute, nameOf: (id: string) => string): ReadonlyArray<Crumb> => {
  const automations = { label: "Automations", href: AppRoute.Automations.href() };
  const runs = { label: "Runs", href: AppRoute.Runs.href() };
  return AppRoute.match(route, {
    Overview: () => [{ label: "Overview" }],
    Automations: () => [{ label: "Automations" }],
    NewAutomation: () => [automations, { label: "New" }],
    Automation: ({ params }) => [automations, { label: nameOf(params.id) }],
    EditAutomation: ({ params }) => [
      automations,
      { label: nameOf(params.id), href: AppRoute.Automation.href({ params }) },
      { label: "Edit" },
    ],
    Runs: () => [{ label: "Runs" }],
    Run: ({ params }) => [runs, { label: shortId(params.id) }],
    Secrets: () => [{ label: "Secrets" }],
    Team: () => [{ label: "Team" }],
    Deliveries: () => [{ label: "Deliveries" }],
    NotFound: () => [{ label: "Not found" }],
  });
};

const Crumbs = (h: H, crumbs: ReadonlyArray<Crumb>) =>
  Breadcrumb(h).children(
    BreadcrumbList(h, { class: "flex-nowrap" }).children(
      crumbs.flatMap((crumb, index) => [
        index > 0 && BreadcrumbSeparator(h).key(`sep-${index}`),
        BreadcrumbItem(h, { class: "min-w-0" })
          .key(`crumb-${index}`)
          .children(
            crumb.href === undefined || index === crumbs.length - 1
              ? BreadcrumbPage(h, { class: "truncate" }).children(crumb.label)
              : BreadcrumbLink(h, { class: "truncate" })
                  .attr("href", crumb.href)
                  .children(crumb.label),
          ),
      ]),
    ),
  );

/** Every automation with its last run's status; the current one is highlighted. */
const AutomationsGroup = (
  h: H,
  route: AppRoute,
  automations: ReadonlyArray<Automation>,
  runs: ReadonlyArray<Run>,
) => {
  const current =
    route._tag === "Automation" || route._tag === "EditAutomation" ? route.params.id : null;
  return SidebarGroup(h).children(
    SidebarGroupLabel(h).children("Automations"),
    h.a
      .attrs({
        href: AppRoute.NewAutomation.href(),
        "aria-label": "New automation",
        title: "New automation",
        "data-sidebar": "group-action",
      })
      .class(
        "absolute top-3.5 right-3 flex aspect-square w-5 items-center justify-center rounded-md text-sidebar-foreground outline-hidden ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 group-data-[collapsible=icon]:hidden [&>svg]:size-4",
      )
      .children(Icon(h, PlusIcon)),
    SidebarGroupContent(h).children(
      SidebarMenu(h)
        .attr("aria-label", "Automation list")
        .children(
          automations.map((automation) => {
            const last = runs.find((run) => run.automationId === automation.id);
            const running = runs.filter(
              (run) => run.automationId === automation.id && run.status === "running",
            ).length;
            return SidebarMenuItem(h)
              .key(automation.id)
              .children(
                SidebarMenuButton(h, {
                  element: h.a.attr(
                    "href",
                    AppRoute.Automation.href({ params: { id: automation.id } }),
                  ),
                  isActive: current === automation.id,
                  size: "sm",
                  tooltip: automation.name,
                }).children(
                  h.span
                    .class("flex size-4 shrink-0 items-center justify-center")
                    .children(
                      automation.enabled
                        ? StatusDot(h, last === undefined ? null : runStatusLook[last.status])
                        : Icon(h, CirclePauseIcon, { class: "size-3.5 text-faint" }),
                    ),
                  h.span
                    .class(automation.enabled ? "" : "text-faint")
                    .children(
                      automation.name,
                      !automation.enabled && h.span.class("sr-only").children(" (disabled)"),
                    ),
                ),
                running > 0 &&
                  // The tooltip wrapper breaks the badge's peer selector, so its top is set here.
                  SidebarMenuBadge(h, {
                    class: "top-1 text-info tabular-nums",
                  }).children(String(running)),
              );
          }),
        ),
    ),
  );
};

const AppModel = Schema.Struct({
  route: AppRoute,
  signedOut: Schema.Boolean,
  logoutError: Schema.NullOr(Schema.String),
});
type AppModel = typeof AppModel.Type;

const AppDef = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: AppModel,
  message: AppMessage,
  queries: {
    automations: { query: ListAutomations, args: () => ({}) },
    runs: { query: ListRuns, args: () => ({ automationId: null }) },
    /** Who is signed in, for the sidebar. */
    viewer: { query: GetViewer, args: () => ({}) },
  },
});

const Shell = (
  h: H,
  model: AppModel,
  automations: ReadonlyArray<Automation>,
  runs: ReadonlyArray<Run>,
  viewer: Viewer | null,
) => {
  const nameOf = (id: string) => automations.find((automation) => automation.id === id)?.name ?? id;
  const runningCount = runs.filter((run) => run.status === "running").length;
  return SidebarProvider(h, {
    props: {},
    onEmit: { Changed: () => undefined },
    view: (sidebar) =>
      SidebarWrapper(h, sidebar).children(
        Sidebar(h, sidebar, { collapsible: "icon" }).children(
          SidebarHeader(h, {
            class: "h-14 justify-center border-b border-sidebar-border px-3",
          }).children(
            h.a
              .attr("href", AppRoute.Overview.href())
              .class(
                "flex items-center gap-2.5 rounded-md text-[15px] font-semibold tracking-[-0.02em] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:-ml-0.5",
              )
              .children(
                Mark(h),
                h.span.class("group-data-[collapsible=icon]:hidden").children("auto"),
              ),
          ),
          SidebarContent(h).children(
            h.nav.attr("aria-label", "Main").children(
              SidebarGroup(h).children(
                SidebarGroupContent(h).children(
                  SidebarMenu(h).children(
                    NAV.map((item) =>
                      SidebarMenuItem(h)
                        .key(item.label)
                        .children(
                          SidebarMenuButton(h, {
                            element: h.a
                              .attr("href", item.href)
                              .attr(
                                "aria-current",
                                item.tags.includes(model.route._tag) ? "page" : undefined,
                              ),
                            isActive: item.tags.includes(model.route._tag),
                            tooltip: item.label,
                          }).children(Icon(h, item.icon), h.span.children(item.label)),
                          item.label === "Runs" &&
                            runningCount > 0 &&
                            SidebarMenuBadge(h, {
                              class: "top-1.5 text-info tabular-nums",
                            })
                              .attr("title", `${runningCount} running`)
                              .children(String(runningCount)),
                        ),
                    ),
                  ),
                ),
              ),
            ),
            AutomationsGroup(h, model.route, automations, runs),
          ),
          SidebarFooter(h, { class: "border-t border-sidebar-border" }).children(
            viewer?.kind === "user" &&
              h.p
                .attr("title", viewer.member.email)
                .class(
                  "truncate px-2 pt-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden",
                )
                .children(viewer.member.name),
            SidebarMenu(h).children(
              SidebarMenuItem(h).children(
                SidebarMenuButton(h, {
                  element: h.button
                    .attr("type", "button")
                    .attr("disabled", h.isRunning(Logout) ? "" : undefined)
                    .on("click", AppMessage.ClickedLogout()),
                  tooltip: "Log out",
                }).children(Icon(h, LogOutIcon), h.span.children("Log out")),
              ),
            ),
          ),
          SidebarRail(h, sidebar),
        ),
        SidebarInset(h, { class: "min-w-0" }).children(
          h.header
            .class(
              "sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background px-3 sm:px-4",
            )
            .children(
              SidebarTrigger(h, sidebar, { class: "-ml-1" }),
              Separator(h, { orientation: "vertical", class: "mr-1 data-vertical:h-4" }),
              Crumbs(h, crumbsOf(model.route, nameOf)),
            ),
          h.div
            .class("mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-6 px-4 py-8 sm:px-8")
            .children(
              model.logoutError !== null && ErrorAlert(h).children(model.logoutError),
              pageOf(h, model.route),
            ),
        ),
      ),
  });
};

/** The root as defined, requiring its Logout Command and queries. Tests resolve them by hand. */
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
    ToastProvider(h, {
      props: { limit: 3 },
      view: (toasts) =>
        h.div.children(
          model.signedOut
            ? h.main.class("flex min-h-svh items-center justify-center px-4 py-12").children(
                LoginPage(h, {
                  props: {
                    error:
                      model.route._tag === "Overview" ? (model.route.search.error ?? null) : null,
                  },
                }),
              )
            : Shell(
                h,
                model,
                AsyncResult.getOrElse(h.queries.automations, () => []),
                AsyncResult.getOrElse(h.queries.runs, () => []),
                AsyncResult.getOrElse(h.queries.viewer, () => null),
              ),
          Toaster(h, toasts),
        ),
    }),
});

/** The root with its Logout Command and queries; the entry provides `AutoClient`, `Session` and the Router. */
export const App = AppNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(Logout.layer, ListAutomations.layer, ListRuns.layer, GetViewer.layer),
  ),
);
