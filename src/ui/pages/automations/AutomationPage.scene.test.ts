import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { Command, Component, Router } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dialog, DialogEvents, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import { ToastProvider } from "@/components/ui/sonner";
import { AutoClientError } from "../../../client/AutoClient.ts";
import { testAutomation, testDelivery, testRun } from "../../../domain/testing.ts";
import type { FirstEvent } from "../../deliveries/FirstEvent.ts";
import { AppRoute } from "../../routes.ts";
import { RefreshRuns } from "../../runs/ListRuns.ts";
import { AutomationPageNoDeps } from "./AutomationPage.ts";
import {
  AutomationActionResult,
  CopyHookUrl,
  copiedHookUrlToast,
  curlExample,
  DeleteAutomation,
  deletedToast,
  queuedRunToast,
} from "./automationsCommands.ts";
import { RunNowForm, RunNowFormEvents } from "./RunNowForm.ts";

const automation = testAutomation({
  ref: "main",
  secrets: [{ secret: "GH_TOKEN", env: "GITHUB_TOKEN" }],
});
const hookPath = `/hooks/${automation.id}`;
const navigation = Router.navigable(AppRoute);

const loadedScene = (value = automation, runs: ReadonlyArray<ReturnType<typeof testRun>> = []) =>
  Effect.map(HtmlScene.make(AutomationPageNoDeps, { id: value.id }), (s) =>
    value.trigger.kind === "schedule"
      ? s.loaded("automation", value).loaded("runs", runs)
      : s.loaded("automation", value).loaded("runs", runs).loaded("firstEvent", arrived),
  );

/** An automation whose sender is connected: its page says nothing about a first event. */
const arrived: FirstEvent = { _tag: "Arrived", delivery: testDelivery(testRun()) };
const firstEvent = Locator.attr("data-first-event");

describe("curlExample", () => {
  it("posts JSON to the URL, with a token placeholder when the trigger needs one", () => {
    assert.strictEqual(
      curlExample("https://auto.example/hooks/a", undefined),
      "curl -X POST https://auto.example/hooks/a -H 'content-type: application/json' -d '{}'",
    );
    assert.strictEqual(
      curlExample("https://auto.example/hooks/a", "HOOK_TOKEN"),
      "curl -X POST 'https://auto.example/hooks/a?token=…' -H 'content-type: application/json' -d '{}'",
    );
  });
});

describe("AutomationPage", () => {
  it.effect("shows the automation's health, webhook and configuration once loaded", () =>
    Effect.gen(function* () {
      const failed = testRun({ status: "failed" });
      const s = yield* HtmlScene.make(AutomationPageNoDeps, { id: automation.id });
      s.expect(Locator.text("Loading automation…"))
        .toExist()
        .loaded("automation", automation)
        .loaded("runs", [failed])
        .loaded("firstEvent", arrived)
        .expect(firstEvent)
        .toBeAbsent()
        .expect(HtmlLocator.role("heading", { name: "Nightly build", level: 1 }))
        .toExist()
        .expect(
          Locator.inside(
            HtmlLocator.role("group", { name: "Status" }),
            Locator.attr("data-status"),
          ),
        )
        .toHaveText("Failed")
        .expect(Locator.attr("data-trigger", "http"))
        .toHaveText("HTTP")
        .expect(Locator.attr("data-strip-status", "failed"))
        .toHaveAttribute("href", `/runs/${failed.id}`)
        .expect(Locator.attr("data-run-id", failed.id))
        .toHaveAttribute("href", `/runs/${failed.id}`)
        .expect(HtmlLocator.role("link", { name: /View all runs/ }))
        .toHaveAttribute("href", `/runs?automation=${automation.id}`)
        .expect(Locator.attr("data-slot", "hook-url"))
        .toHaveText(hookPath)
        .expect(Locator.text(curlExample(hookPath, undefined)))
        .toExist()
        .expect(Locator.text("/repos/nightly"))
        .toExist()
        .expect(Locator.text("main"))
        .toExist()
        .expect(Locator.text("NODE_ENV"))
        .toExist()
        .expect(Locator.text("production"))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "GH_TOKEN" }))
        .toHaveAttribute("href", "/secrets")
        .expect(Locator.text("GITHUB_TOKEN"))
        .toExist()
        .expect(Locator.text("2026-01-01 00:00:00 UTC"))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "Edit Nightly build" }))
        .toHaveAttribute("href", `/automations/${automation.id}/edit`);
    }),
  );

  it.effect("says there are no runs yet, and offers to queue one", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      s.expect(Locator.text("No runs yet"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Queue a run" }))
        .expect(HtmlLocator.role("heading", { name: "Run Nightly build now" }))
        .toExist();
    }),
  );

  it.effect("names the secret that holds an HTTP trigger's token", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene(
        testAutomation({ trigger: { kind: "http", tokenSecret: "HOOK_TOKEN" } }),
      );
      s.expect(Locator.attr("data-trigger", "http"))
        .toHaveText("HTTP · token")
        .expect(Locator.text(curlExample(hookPath, "HOOK_TOKEN")))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "HOOK_TOKEN" }))
        .toHaveAttribute("href", "/secrets");
    }),
  );

  it.effect("shows a Sentry trigger's filters instead of a curl, and that it is disabled", () =>
    Effect.gen(function* () {
      const sentry = testAutomation({
        enabled: false,
        trigger: {
          kind: "sentry",
          clientSecret: "SENTRY_CLIENT_SECRET",
          authToken: "SENTRY_AUTH_TOKEN",
          filters: { on: ["created", "regression"], projects: ["api"], levels: ["error"] },
        },
      });
      const s = yield* loadedScene(sentry);
      s.expect(Locator.attr("data-trigger", "sentry"))
        .toHaveText("Sentry")
        .expect(Locator.text("Disabled"))
        .toExist()
        .expect(HtmlLocator.role("group", { name: "curl example" }))
        .toBeAbsent()
        .expect(Locator.text("created, regression"))
        .toExist()
        .expect(Locator.text("api"))
        .toExist()
        .expect(Locator.attr("data-slot", "sentry-note"))
        .toExist();
    }),
  );

  it.effect("shows a schedule trigger's cron and timezone instead of a curl", () =>
    Effect.gen(function* () {
      const scheduled = testAutomation({
        trigger: { kind: "schedule", cron: "0 3 * * *", timezone: "Europe/Berlin" },
      });
      const s = yield* loadedScene(scheduled);
      s.expect(Locator.attr("data-trigger", "schedule"))
        .toHaveText("Schedule")
        .expect(Locator.attr("data-slot", "schedule-note"))
        .toExist()
        .expect(Locator.text("0 3 * * *"))
        .toExist()
        .expect(Locator.text("Europe/Berlin"))
        .toExist()
        .expect(Locator.text("Next runs"))
        .toExist()
        .expect(Locator.attr("data-slot", "hook-url"))
        .toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "Copy webhook URL" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("group", { name: "curl example" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("group", { name: "Sentry filters" }))
        .toBeAbsent();
    }),
  );

  it.effect("shows its notification rule in the configuration", () =>
    Effect.gen(function* () {
      const notified = testAutomation({
        notify: { secret: "SLACK_WEBHOOK", on: ["failed", "interrupted"] },
      });
      const s = yield* loadedScene(notified);
      s.expect(Locator.text("SLACK_WEBHOOK on failed, interrupted")).toExist();
    }),
  );

  it.effect("shows an empty state with a way back when the automation is gone", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AutomationPageNoDeps, { id: automation.id });
      s.loadFailed(
        "automation",
        new AutoClientError({ message: "automation not found", status: 404, code: "NotFound" }),
      )
        .loaded("runs", [])
        .expect(Locator.text("Automation not found"))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "Back to automations" }))
        .toHaveAttribute("href", "/automations");
    }),
  );

  it.effect("says why the automation could not be read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AutomationPageNoDeps, { id: automation.id });
      s.loadFailed(
        "automation",
        new AutoClientError({ message: "server down", status: 500, code: "Internal" }),
      )
        .loaded("runs", [])
        .expect(HtmlLocator.role("alert"))
        .toHaveText("server down")
        .expect(HtmlLocator.role("link", { name: "Back to automations" }))
        .toExist();
    }),
  );

  it.effect("shows why its runs could not be read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AutomationPageNoDeps, { id: automation.id });
      s.loaded("automation", automation)
        .loadFailed(
          "runs",
          new AutoClientError({ message: "runs unavailable", status: 500, code: "Internal" }),
        )
        .loaded("firstEvent", arrived)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("runs unavailable");
    }),
  );

  it.effect("copies the webhook URL from the card and from the menu, and toasts it", () =>
    Effect.gen(function* () {
      const url = `https://auto.example${hookPath}`;
      const s = yield* loadedScene();
      s.click(HtmlLocator.role("button", { name: "Copy webhook URL" }))
        .expectExact(CopyHookUrl.make({ automationId: automation.id }))
        .resolve(CopyHookUrl, AutomationActionResult.CopiedHookUrl({ url, copied: false }))
        .sent(ToastProvider, copiedHookUrlToast(url, false))
        .childEmit(
          DropdownMenu,
          automation.id,
          MenuEvents.RequestedOpen({ reason: "trigger-press", triggerId: null }),
        )
        .expect(HtmlLocator.role("menuitem", { name: "Deliveries of Nightly build" }))
        .toHaveAttribute("href", `/deliveries?automation=${automation.id}`)
        .expect(HtmlLocator.role("menuitem", { name: "Edit Nightly build" }))
        .toBeAbsent()
        .childEmit(DropdownMenu, automation.id, MenuEvents.Picked({ value: "copy-hook-url" }))
        .expectExact(CopyHookUrl.make({ automationId: automation.id }))
        .resolve(CopyHookUrl, AutomationActionResult.CopiedHookUrl({ url, copied: true }))
        .sent(ToastProvider, copiedHookUrlToast(url, true));
    }),
  );

  it.effect("deletes the automation once confirmed, then goes to the automations", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      s.childEmit(DropdownMenu, automation.id, MenuEvents.Picked({ value: "delete" }))
        .expect(HtmlLocator.role("heading", { name: "Delete Nightly build?" }))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Keep Nightly build" }))
        .expect(HtmlLocator.role("heading", { name: "Delete Nightly build?" }))
        .toBeAbsent()
        .childEmit(DropdownMenu, automation.id, MenuEvents.Picked({ value: "delete" }))
        .childEmit(
          Dialog,
          "delete-automation",
          DialogEvents.RequestedClose({ reason: "escape-key" }),
        )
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
        .expectExact(navigation.Automations.push().pipe(Command.asNoop))
        .resolve(Router.Push, "navigated");
    }),
  );

  it.effect("shows why a delete failed", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      s.childEmit(DropdownMenu, automation.id, MenuEvents.Picked({ value: "delete" }))
        .click(HtmlLocator.role("button", { name: "Confirm delete Nightly build" }))
        .resolve(
          DeleteAutomation,
          AutomationActionResult.FailedDeleteAutomation({
            id: automation.id,
            reason: "server down",
          }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("server down");
    }),
  );

  it.effect("runs the automation now in a sheet, then opens the queued run", () =>
    Effect.gen(function* () {
      const queued = testRun({ status: "queued" });
      const response = { delivery: testDelivery(queued), run: queued };
      const s = yield* loadedScene();
      s.click(HtmlLocator.role("button", { name: "Run now: Nightly build" }))
        .expect(HtmlLocator.role("button", { name: "Run now: Nightly build" }))
        .toHaveAttribute("aria-expanded", "true")
        .childEmit(RunNowForm, automation.id, RunNowFormEvents.Queued({ response }))
        .sent(ToastProvider, queuedRunToast(response))
        .expectExact(navigation.Run.push({ params: { id: queued.id } }).pipe(Command.asNoop))
        .resolve(Router.Push, "navigated")
        .expect(HtmlLocator.role("heading", { name: "Run Nightly build now" }))
        .toBeAbsent();
    }),
  );

  it.effect("waits for the first event, says why one was refused, and tells its arrival", () =>
    Effect.gen(function* () {
      const run = testRun();
      const refused = {
        ...testDelivery(null),
        status: "rejected" as const,
        reason: "token required",
      };
      const s = yield* HtmlScene.make(AutomationPageNoDeps, { id: automation.id });
      s.loaded("automation", automation)
        .loaded("runs", [])
        .loaded("firstEvent", { _tag: "Waiting" })
        .expect(firstEvent)
        .toHaveText(/Waiting for the first event.*with the curl command/)
        .loaded("firstEvent", { _tag: "Refused", delivery: refused })
        .expect(firstEvent)
        .toHaveText(/The last request was refused\s*token required\..*Check the token/)
        .expect(HtmlLocator.role("link", { name: "View delivery" }))
        .toHaveAttribute(
          "href",
          `/deliveries?automation=${refused.automationId}&delivery=${refused.id}`,
        )
        .loaded("firstEvent", { _tag: "Arrived", delivery: testDelivery(run) })
        // The runs are read again, to list the one it started.
        .expectExact(RefreshRuns.make().pipe(Command.asNoop))
        .resolve(RefreshRuns, Component.noop)
        .expect(firstEvent)
        .toHaveText(/First event received.*started a run/)
        .expect(HtmlLocator.role("link", { name: "View run" }))
        .toHaveAttribute("href", `/runs/${run.id}`);
    }),
  );

  it.effect("tells a filtered first event from a failed connection", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AutomationPageNoDeps, { id: automation.id });
      s.loaded("automation", testAutomation({ enabled: false }))
        .loaded("runs", [])
        .loaded("firstEvent", { _tag: "Waiting" })
        .expect(firstEvent)
        .toHaveText(/The automation is disabled/)
        .loaded("firstEvent", { _tag: "Arrived", delivery: testDelivery(null) })
        .resolve(RefreshRuns, Component.noop)
        .expect(firstEvent)
        .toHaveText(/The connection works\. This event started no run: automation is disabled\./);
    }),
  );

  it.effect("walks through the Sentry side while nothing has come from it", () =>
    Effect.gen(function* () {
      const sentry = testAutomation({
        trigger: {
          kind: "sentry",
          clientSecret: "SENTRY_CLIENT_SECRET",
          authToken: "SENTRY_AUTH_TOKEN",
          filters: { on: ["created"] },
        },
      });
      const s = yield* HtmlScene.make(AutomationPageNoDeps, { id: sentry.id });
      s.loaded("automation", sentry)
        .loaded("runs", [])
        .loaded("firstEvent", { _tag: "Waiting" })
        .expect(firstEvent)
        .toHaveText(/open your Internal Integration.*Set its Webhook URL.*check issue\..*Save it/);
    }),
  );
});
