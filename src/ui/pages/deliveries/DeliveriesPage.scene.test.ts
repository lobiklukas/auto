import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Command, Router } from "effect/ui";
import { BackToList } from "@/components/ListDetailSection";
import { ToastProvider } from "@/components/ui/sonner";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import type { Delivery } from "../../../domain/Delivery.ts";
import { DeliveryId } from "../../../domain/Ids.ts";
import { testAutomation, testDelivery, testRun } from "../../../domain/testing.ts";
import { AppRoute } from "../../routes.ts";
import { ReplayDelivery } from "./commands.ts";
import { DeliveriesMessage } from "./DeliveriesModel.ts";
import { DeliveriesPageNoDeps, replayedToast } from "./DeliveriesPage.ts";

const automation = testAutomation();
const run = testRun({ status: "succeeded" });
const sentryEvent = { source: "sentry", issueId: "7904415565", shortId: "PAT-CM-C" };
const accepted: Delivery = {
  ...testDelivery(run),
  source: "sentry",
  headers: { "sentry-hook-resource": "issue" },
  body: { action: "created", data: { issue: { id: "7904415565" } } },
  event: sentryEvent,
  dedupeKey: "sentry:7904415565",
};
const ignored: Delivery = {
  ...testDelivery(null),
  id: DeliveryId.make("dlv_00000000000000000000000001"),
  reason: "levels: warning is not one of error, fatal",
};

const filtered = AppRoute.Deliveries({ search: { automation: automation.id } });
const selected = (delivery: Delivery) =>
  AppRoute.Deliveries({ search: { automation: automation.id, delivery: delivery.id } });

/** What the page writes to the URL; the Router answers with the new route as props. */
const patched = (route: typeof filtered, patch: Router.SearchPatch<typeof filtered>) =>
  Router.patchSearch(AppRoute, route, patch).pipe(Command.asNoop);

const loadedScene = HtmlScene.make(DeliveriesPageNoDeps, { route: filtered }).pipe(
  Effect.map((s) =>
    s.loaded("automations", [automation]).loaded("deliveries", [ignored, accepted]),
  ),
);

describe("replayedToast", () => {
  it("names the new delivery and its status", () => {
    expect(replayedToast({ ...accepted, status: "pending" }).toast).toEqual({
      id: `replayed-${accepted.id}`,
      title: `Replayed as ${accepted.id}: pending`,
      type: "success",
    });
  });
});

describe("DeliveriesPage", () => {
  it.effect("lists an automation's deliveries with their status and reason", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene;
      s.expect(HtmlLocator.label("Filter by automation"))
        .toHaveValue(automation.id)
        .expect(Locator.text("levels: warning is not one of error, fatal"))
        .toExist()
        .expect(HtmlLocator.role("list", { name: "Delivery history" }))
        .toExist()
        .expect(HtmlLocator.role("heading", { name: "Deliveries", level: 1 }))
        .toExist()
        .change(HtmlLocator.label("Filter by automation"), "")
        .expectExact(patched(filtered, { automation: undefined, delivery: undefined }))
        .resolve(Router.PatchSearch, "navigated")
        .props({ route: AppRoute.Deliveries({ search: {} }) })
        .loaded("deliveries", [])
        .expect(Locator.text("No deliveries yet"))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "Open automations" }))
        .toHaveAttribute("href", "/automations");
    }),
  );

  it.effect("shows a delivery's headers, body, event and run, and replays it", () =>
    Effect.gen(function* () {
      const replayed: Delivery = {
        ...accepted,
        id: DeliveryId.make("dlv_00000000000000000000000002"),
        status: "pending",
        runId: null,
        event: null,
      };
      const s = yield* loadedScene;
      s.expect(HtmlLocator.role("link", { name: /accepted/ }))
        .toHaveAttribute("href", `/deliveries?automation=${automation.id}&delivery=${accepted.id}`)
        .props({ route: selected(accepted) })
        .expectHas(HtmlCommand.Focus.make({ ref: BackToList }))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.text("Loading delivery…"))
        .toExist()
        .loaded("delivery", { delivery: accepted, run })
        .expect(HtmlLocator.role("link", { name: /accepted/ }))
        .toHaveAttribute("aria-current", "true")
        .expect(HtmlLocator.label("Headers"))
        .toHaveText(/sentry-hook-resource/)
        .expect(HtmlLocator.label("Event"))
        .toHaveText(/PAT-CM-C/)
        .expect(HtmlLocator.role("link", { name: `${run.id} (succeeded)` }))
        .toHaveAttribute("href", `/runs/${run.id}`)
        .expect(HtmlLocator.role("link", { name: automation.name }))
        .toHaveAttribute("href", `/automations/${automation.id}`)
        .expect(HtmlLocator.label("Body"))
        .toHaveText(/7904415565/)
        .click(HtmlLocator.role("button", { name: "Replay" }))
        .expectExact(ReplayDelivery.make({ id: accepted.id }))
        .resolve(ReplayDelivery, DeliveriesMessage.SucceededReplay({ delivery: replayed }))
        .sent(ToastProvider, replayedToast(replayed))
        .expectExact(patched(selected(accepted), { delivery: replayed.id }))
        .resolve(Router.PatchSearch, "navigated")
        .props({ route: selected(replayed) })
        .resolve(HtmlCommand.Focus, { found: true })
        // The source's detail, with its Replay, is not shown under the new selection.
        .expect(Locator.text("Loading delivery…"))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Replay" }))
        .toBeAbsent()
        .loaded("delivery", { delivery: replayed, run: null })
        .expect(Locator.text(replayed.id))
        .toExist();
    }),
  );

  it.effect("links back to the filtered list, and leaves focus alone when the filter changes", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DeliveriesPageNoDeps, { route: selected(accepted) });
      s.loaded("automations", [automation])
        .loaded("deliveries", [ignored, accepted])
        .loaded("delivery", { delivery: accepted, run })
        .expect(HtmlLocator.role("link", { name: "All deliveries" }))
        .toHaveAttribute("href", `/deliveries?automation=${automation.id}`)
        .props({ route: filtered })
        .resolve(HtmlCommand.Focus, { found: true })
        // Another automation's list leaves focus on the filter.
        .props({ route: selected(accepted) })
        .resolve(HtmlCommand.Focus, { found: true })
        .props({ route: AppRoute.Deliveries({ search: {} }) })
        .loaded("deliveries", [ignored, accepted])
        .expectNone();
    }),
  );

  it.effect("cannot replay a rejected delivery", () =>
    Effect.gen(function* () {
      const rejected: Delivery = { ...ignored, status: "rejected", body: null };
      const s = yield* HtmlScene.make(DeliveriesPageNoDeps, { route: selected(rejected) });
      s.loaded("automations", [automation])
        .loaded("deliveries", [rejected])
        .loaded("delivery", { delivery: rejected, run: null })
        .expect(HtmlLocator.role("button", { name: "Replay" }))
        .toBeDisabled();
    }),
  );

  it.effect("shows why a delivery could not be replayed while that delivery is selected", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DeliveriesPageNoDeps, { route: selected(accepted) });
      s.loaded("automations", [automation])
        .loaded("deliveries", [ignored, accepted])
        .loaded("delivery", { delivery: accepted, run })
        .click(HtmlLocator.role("button", { name: "Replay" }))
        .resolve(
          ReplayDelivery,
          DeliveriesMessage.FailedReplay({ id: accepted.id, reason: "server down" }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("server down")
        .props({ route: selected(ignored) })
        .resolve(HtmlCommand.Focus, { found: true })
        .loaded("delivery", { delivery: ignored, run: null })
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent();
    }),
  );
});
