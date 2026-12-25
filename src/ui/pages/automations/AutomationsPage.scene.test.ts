import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import { Command, Router } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dialog, DialogEvents, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import { ToastProvider } from "@/components/ui/sonner";
import { AutoClientError } from "../../../client/AutoClient.ts";
import { testAutomation, testDelivery, testRun } from "../../../domain/testing.ts";
import { AppRoute } from "../../routes.ts";
import {
  AutomationActionResult,
  CopyHookUrl,
  copiedHookUrlToast,
  DeleteAutomation,
  deletedToast,
  queuedRunToast,
} from "./automationsCommands.ts";
import { AutomationsPageNoDeps, matchingAutomations } from "./AutomationsPage.ts";
import { nextRunOf } from "./automationViews.ts";
import { RunNowForm, RunNowFormEvents } from "./RunNowForm.ts";

const automation = testAutomation();
const sentry = testAutomation({
  id: "aut_00000000000000000000000001",
  name: "Sentry fix",
  repo: "https://github.com/acme/api.git",
  enabled: false,
  trigger: {
    kind: "sentry",
    clientSecret: "SENTRY_CLIENT_SECRET",
    authToken: "SENTRY_AUTH_TOKEN",
    filters: { on: ["created"] },
  },
});
const row = (id: string) => Locator.attr("data-automation-id", id);
const search = HtmlLocator.role("searchbox", { name: "Search automations" });

/** A scene past the initial loads, showing `automations` and `runs`. */
const loadedScene = (
  automations = [automation, sentry],
  runs: ReadonlyArray<ReturnType<typeof testRun>> = [],
) =>
  Effect.map(HtmlScene.make(AutomationsPageNoDeps, {}), (s) =>
    s.loaded("automations", automations).loaded("runs", runs),
  );

describe("matchingAutomations", () => {
  it("matches the name or the repository, ignoring case and surrounding spaces", () => {
    assert.deepStrictEqual(matchingAutomations([automation, sentry], "  "), [automation, sentry]);
    assert.deepStrictEqual(matchingAutomations([automation, sentry], "NIGHTLY"), [automation]);
    assert.deepStrictEqual(matchingAutomations([automation, sentry], "acme/api"), [sentry]);
  });
});

describe("nextRunOf", () => {
  const now = DateTime.makeUnsafe("2026-01-01T12:00:00.000Z");
  const nightly = testAutomation({
    trigger: { kind: "schedule", cron: "0 3 * * *", timezone: "Europe/Berlin" },
  });

  it("is the schedule's next slot, in its own timezone", () => {
    assert.strictEqual(nextRunOf(nightly, now), "2026-01-02T02:00:00.000Z");
  });

  it("is null for a disabled schedule and for the other triggers", () => {
    assert.isNull(nextRunOf({ ...nightly, enabled: false }, now));
    assert.isNull(nextRunOf(automation, now));
  });
});

describe("AutomationsPage", () => {
  it.effect(
    "shows skeleton rows, then a row per automation with its status, trigger and runs",
    () =>
      Effect.gen(function* () {
        const failed = testRun({ status: "failed" });
        const s = yield* HtmlScene.make(AutomationsPageNoDeps, {});
        s.expect(Locator.text("Loading automations…"))
          .toExist()
          .loaded("automations", [automation, sentry])
          .loaded("runs", [failed])
          .expect(Locator.text("Loading automations…"))
          .toBeAbsent()
          .expect(HtmlLocator.role("heading", { name: "Automations" }))
          .toExist()
          .expect(Locator.text("2 automations"))
          .toExist()
          .expect(HtmlLocator.role("link", { name: "Nightly build" }))
          .toHaveAttribute("href", `/automations/${automation.id}`)
          .expect(Locator.text(`${automation.repo} · ${automation.autoDir}`))
          .toExist()
          .expect(Locator.attr("data-trigger", "http"))
          .toHaveText("HTTP")
          .expect(Locator.attr("data-trigger", "sentry"))
          .toHaveText("Sentry")
          .expect(Locator.attr("data-last-status", "failed"))
          .toHaveText("Failed")
          .expect(Locator.attr("data-last-status", "none"))
          .toHaveText("No runs yet")
          .expect(Locator.attr("data-strip-status", "failed"))
          .toHaveAttribute("href", `/runs/${failed.id}`)
          .expect(Locator.text("Disabled"))
          .toExist()
          .expect(row(sentry.id))
          .toHaveAttribute("data-enabled", "false")
          .expect(HtmlLocator.role("link", { name: "New automation" }))
          .toHaveAttribute("href", "/automations/new");
      }),
  );

  it.effect("offers to create the first automation", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([]);
      s.expect(Locator.text("No automations yet"))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "Create automation" }))
        .toHaveAttribute("href", "/automations/new");
    }),
  );

  it.effect("filters by name or repository, and says when nothing matches", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      s.type(search, "acme")
        .expect(row(sentry.id))
        .toExist()
        .expect(row(automation.id))
        .toBeAbsent()
        .expect(Locator.text("1 of 2 automations"))
        .toExist()
        .type(search, "nothing here")
        .expect(Locator.text("No automations match “nothing here”"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Clear search" }))
        .expect(search)
        .toHaveValue("")
        .expect(row(automation.id))
        .toExist();
    }),
  );

  it.effect("says why the automations could not be read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AutomationsPageNoDeps, {});
      s.loadFailed(
        "automations",
        new AutoClientError({ message: "server down", status: 500, code: "Internal" }),
      )
        .loaded("runs", [])
        .expect(HtmlLocator.role("alert"))
        .toHaveText("server down")
        .expect(Locator.text("Loading automations…"))
        .toBeAbsent();
    }),
  );

  it.effect("links Edit and Deliveries from each automation's menu", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      s.expect(HtmlLocator.role("button", { name: "More actions for Nightly build" }))
        .toExist()
        .childEmit(
          DropdownMenu,
          automation.id,
          MenuEvents.RequestedOpen({ reason: "trigger-press", triggerId: null }),
        )
        .expect(HtmlLocator.role("menuitem", { name: "Edit Nightly build" }))
        .toHaveAttribute("href", `/automations/${automation.id}/edit`)
        .expect(HtmlLocator.role("menuitem", { name: "Deliveries of Nightly build" }))
        .toHaveAttribute("href", `/deliveries?automation=${automation.id}`)
        .expect(HtmlLocator.role("menuitem", { name: "Copy webhook URL of Nightly build" }))
        .toExist()
        .expect(HtmlLocator.role("menuitem", { name: "Delete Nightly build" }))
        .toExist()
        .childEmit(DropdownMenu, automation.id, MenuEvents.Picked({ value: "edit" }))
        .childEmit(
          DropdownMenu,
          automation.id,
          MenuEvents.RequestedClose({ reason: "item-press" }),
        );
    }),
  );

  it.effect("copies the absolute webhook URL and toasts it", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      const url = `https://auto.example/hooks/${automation.id}`;
      s.childEmit(DropdownMenu, automation.id, MenuEvents.Picked({ value: "copy-hook-url" }))
        .expectExact(CopyHookUrl.make({ automationId: automation.id }))
        .resolve(CopyHookUrl, AutomationActionResult.CopiedHookUrl({ url, copied: true }))
        .sent(ToastProvider, copiedHookUrlToast(url, true));
      assert.strictEqual(
        copiedHookUrlToast(url, true).toast.title,
        `Copied the webhook URL ${url}`,
      );
      assert.strictEqual(copiedHookUrlToast(url, false).toast.title, `Webhook URL: ${url}`);
    }),
  );

  it.effect("deletes an automation once confirmed, and keeps it otherwise", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      s.childEmit(DropdownMenu, automation.id, MenuEvents.Picked({ value: "delete" }))
        .expect(HtmlLocator.role("heading", { name: "Delete Nightly build?" }))
        .toExist()
        .expect(
          Locator.text(
            "Its queued runs are cancelled and its webhook stops accepting requests. Runs already going finish.",
          ),
        )
        .toExist()
        .click(HtmlLocator.role("button", { name: "Keep Nightly build" }))
        .expect(HtmlLocator.role("heading", { name: "Delete Nightly build?" }))
        .toBeAbsent()
        .expectNone()
        .childEmit(DropdownMenu, automation.id, MenuEvents.Picked({ value: "delete" }))
        .click(HtmlLocator.role("button", { name: "Confirm delete Nightly build" }))
        .expectExact(DeleteAutomation.make({ id: automation.id, name: automation.name }))
        .resolve(
          DeleteAutomation,
          AutomationActionResult.SucceededDeleteAutomation({
            id: automation.id,
            name: automation.name,
          }),
        )
        .sent(ToastProvider, deletedToast(automation.id, automation.name))
        .loaded("automations", [sentry])
        .expect(row(automation.id))
        .toBeAbsent();
    }),
  );

  it.effect("closes the delete dialog on Escape, and shows why a delete failed", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      s.childEmit(DropdownMenu, automation.id, MenuEvents.Picked({ value: "delete" }))
        .childEmit(
          Dialog,
          "delete-automation",
          DialogEvents.RequestedClose({ reason: "escape-key" }),
        )
        .expect(HtmlLocator.role("heading", { name: "Delete Nightly build?" }))
        .toBeAbsent()
        .childEmit(DropdownMenu, automation.id, MenuEvents.Picked({ value: "delete" }))
        .click(HtmlLocator.role("button", { name: "Confirm delete Nightly build" }))
        .resolve(
          DeleteAutomation,
          AutomationActionResult.FailedDeleteAutomation({
            id: automation.id,
            reason: "automation not found",
          }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("automation not found");
    }),
  );

  it.effect("runs an automation now in a sheet, then opens the queued run", () =>
    Effect.gen(function* () {
      const queued = testRun({ status: "queued" });
      const response = { delivery: testDelivery(queued), run: queued };
      const s = yield* loadedScene();
      s.click(HtmlLocator.role("button", { name: "Run now: Nightly build" }))
        .expect(HtmlLocator.role("button", { name: "Run now: Nightly build" }))
        .toHaveAttribute("aria-expanded", "true")
        .expect(HtmlLocator.role("heading", { name: "Run Nightly build now" }))
        .toExist()
        .childEmit(RunNowForm, automation.id, RunNowFormEvents.Queued({ response }))
        .sent(ToastProvider, queuedRunToast(response))
        .expectExact(
          Router.navigable(AppRoute)
            .Run.push({ params: { id: queued.id } })
            .pipe(Command.asNoop),
        )
        .resolve(Router.Push, "navigated")
        .expect(HtmlLocator.role("button", { name: "Run now: Nightly build" }))
        .toHaveAttribute("aria-expanded", "false");
      assert.strictEqual(queuedRunToast(response).toast.title, "Run queued");
    }),
  );

  it.effect("closes the run-now sheet on Cancel", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      s.click(HtmlLocator.role("button", { name: "Run now: Sentry fix" }))
        .childEmit(RunNowForm, sentry.id, RunNowFormEvents.RequestedClose())
        .expect(HtmlLocator.role("heading", { name: "Run Sentry fix now" }))
        .toBeAbsent();
    }),
  );
});
