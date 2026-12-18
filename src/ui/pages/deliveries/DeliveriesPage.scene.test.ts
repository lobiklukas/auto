import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import type { Delivery } from "../../../domain/Delivery.ts";
import { DeliveryId } from "../../../domain/Ids.ts";
import { testAutomation, testDelivery, testRun } from "../../../domain/testing.ts";
import {
  LoadDeliveries,
  LoadDelivery,
  LoadDeliveryAutomations,
  ReplayDelivery,
} from "./commands.ts";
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

const loadedScene = HtmlScene.make(DeliveriesPageNoDeps, { automationId: automation.id }).pipe(
  Effect.map((s) =>
    s
      .expectExact(
        LoadDeliveryAutomations.make(),
        LoadDeliveries.make({ automationId: automation.id }),
      )
      .resolve(
        LoadDeliveryAutomations,
        DeliveriesMessage.SucceededLoadAutomations({ automations: [automation] }),
      )
      .resolve(
        LoadDeliveries,
        DeliveriesMessage.SucceededLoadDeliveries({
          automationId: automation.id,
          deliveries: [ignored, accepted],
        }),
      ),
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
        .expectExact(LoadDeliveries.make({ automationId: null }))
        .resolve(
          LoadDeliveries,
          DeliveriesMessage.SucceededLoadDeliveries({ automationId: null, deliveries: [] }),
        )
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
        .expectExact(LoadDelivery.make({ id: accepted.id }))
        .resolve(LoadDelivery, DeliveriesMessage.SucceededLoadDelivery({ delivery: accepted, run }))
        .expect(HtmlLocator.label("Headers"))
        .toHaveText(/sentry-hook-resource/)
        .expect(HtmlLocator.label("Event"))
        .toHaveText(/PAT-CM-C/)
        .expect(HtmlLocator.role("link", { name: `${run.id} (succeeded)` }))
        .toHaveAttribute("href", `/?run=${run.id}`)
        .click(HtmlLocator.role("button", { name: "Replay" }))
        .expectExact(ReplayDelivery.make({ id: accepted.id }))
        .resolve(ReplayDelivery, DeliveriesMessage.SucceededReplay({ delivery: replayed }))
        .expectExact(
          LoadDelivery.make({ id: replayed.id }),
          LoadDeliveries.make({ automationId: automation.id }),
        )
        .resolve(
          LoadDelivery,
          DeliveriesMessage.SucceededLoadDelivery({
            delivery: { ...replayed, status: "accepted", runId: run.id, event: sentryEvent },
            run,
          }),
        )
        .resolve(
          LoadDeliveries,
          DeliveriesMessage.SucceededLoadDeliveries({
            automationId: automation.id,
            deliveries: [replayed, ignored, accepted],
          }),
        )
        .expect(HtmlLocator.role("status"))
        .toHaveText(`Replayed as ${replayed.id}: pending.`);
    }),
  );

  it.effect("cannot replay a rejected delivery", () =>
    Effect.gen(function* () {
      const rejected: Delivery = { ...ignored, status: "rejected", body: null };
      const s = yield* loadedScene;
      s.click(HtmlLocator.role("button", { name: /ignored/ }))
        .resolve(
          LoadDelivery,
          DeliveriesMessage.SucceededLoadDelivery({ delivery: rejected, run: null }),
        )
        .expect(HtmlLocator.role("button", { name: "Replay" }))
        .toBeDisabled();
    }),
  );
});
