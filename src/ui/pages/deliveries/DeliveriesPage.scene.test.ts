import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { Command, Router } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import type { Delivery } from "../../../domain/Delivery.ts";
import { DeliveryId } from "../../../domain/Ids.ts";
import { testAutomation, testDelivery, testRun } from "../../../domain/testing.ts";
import { AppRoute } from "../../routes.ts";
import { ReplayDelivery } from "./commands.ts";
import { DeliveriesMessage } from "./DeliveriesModel.ts";
import { DeliveriesPageNoDeps } from "./DeliveriesPage.ts";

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
        .change(HtmlLocator.label("Filter by automation"), "")
        .expectExact(patched(filtered, { automation: undefined, delivery: undefined }))
        .resolve(Router.PatchSearch, "navigated")
        .props({ route: AppRoute.Deliveries({ search: {} }) })
        .loaded("deliveries", [])
        .expect(Locator.text("No deliveries yet"))
        .toExist();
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
      s.click(HtmlLocator.role("button", { name: /accepted/ }))
        .expectExact(patched(filtered, { delivery: accepted.id }))
        .resolve(Router.PatchSearch, "navigated")
        .props({ route: selected(accepted) })
        .expect(Locator.text("Loading delivery…"))
        .toExist()
        .loaded("delivery", { delivery: accepted, run })
        .expect(HtmlLocator.role("button", { name: /accepted/ }))
        .toHaveAttribute("aria-pressed", "true")
        .expect(HtmlLocator.label("Headers"))
        .toHaveText(/sentry-hook-resource/)
        .expect(HtmlLocator.label("Event"))
        .toHaveText(/PAT-CM-C/)
        .expect(HtmlLocator.role("link", { name: `${run.id} (succeeded)` }))
        .toHaveAttribute("href", `/?run=${run.id}`)
        .click(HtmlLocator.role("button", { name: "Replay" }))
        .expectExact(ReplayDelivery.make({ id: accepted.id }))
        .resolve(ReplayDelivery, DeliveriesMessage.SucceededReplay({ delivery: replayed }))
        .expectExact(patched(selected(accepted), { delivery: replayed.id }))
        .resolve(Router.PatchSearch, "navigated")
        .expect(HtmlLocator.role("status"))
        .toHaveText(`Replayed as ${replayed.id}: pending.`);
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
});
