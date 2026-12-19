import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { Command, Router } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import type { Run } from "../../../domain/Run.ts";
import { testAutomation, testDelivery, testLogChunk, testRun } from "../../../domain/testing.ts";
import { AppRoute } from "../../routes.ts";
import type { FollowedRun } from "../../runs/FollowRun.ts";
import { CancelRun, CopyHookUrl, DeleteAutomation, RetryRun } from "./commands.ts";
import { OverviewMessage, type OverviewRoute } from "./OverviewModel.ts";
import { OverviewPageNoDeps } from "./OverviewPage.ts";
import { RunNowForm, RunNowFormEvents } from "./RunNowForm.ts";

const automation = testAutomation();
const runLink = (run: Run) => Locator.attr("data-run-id", run.id);
const home = AppRoute.Overview({ search: {} });
const selecting = (run: Run) => AppRoute.Overview({ search: { run: run.id } });

/** What the page writes to the URL; the Router answers with the new route as props. */
const patched = (route: OverviewRoute, patch: Router.SearchPatch<OverviewRoute>) =>
  Router.patchSearch(AppRoute, route, patch).pipe(Command.asNoop);

const followed = (run: Run, logs: FollowedRun["logs"] = [], done = true): FollowedRun => ({
  run,
  logs,
  done,
});

/** A scene past the initial loads, showing `automation` and `runs`, at `route`. */
const loadedScene = (runs: ReadonlyArray<Run> = [], route: OverviewRoute = home) =>
  Effect.map(HtmlScene.make(OverviewPageNoDeps, { route }), (s) =>
    s.loaded("automations", [automation]).loaded("runs", runs),
  );

describe("OverviewPage", () => {
  it.effect("shows its automations once loaded, with their policy and webhook", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OverviewPageNoDeps, { route: home });
      s.expect(Locator.text("Loading automations…"))
        .toExist()
        .loaded("automations", [automation])
        .loaded("runs", [])
        .expect(Locator.text("Nightly build"))
        .toExist()
        .expect(Locator.text("NODE_ENV"))
        .toExist()
        .expect(Locator.text(`${automation.repo} · ${automation.autoDir}`))
        .toExist()
        .expect(Locator.text("default branch · concurrency 1 · 3 attempts · dedupe active"))
        .toExist()
        .expect(Locator.text(`POST /hooks/${automation.id}`))
        .toExist()
        .expect(Locator.text("No runs yet"))
        .toExist();
    }),
  );

  it.effect("links each automation to its form and deliveries, and deletes it once confirmed", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      s.expect(HtmlLocator.role("link", { name: "New automation" }))
        .toHaveAttribute("href", "/automations/new")
        .expect(HtmlLocator.role("link", { name: "Edit Nightly build" }))
        .toHaveAttribute("href", `/automations/${automation.id}/edit`)
        .expect(HtmlLocator.role("link", { name: "Deliveries of Nightly build" }))
        .toHaveAttribute("href", `/deliveries?automation=${automation.id}`)
        .click(HtmlLocator.role("button", { name: "Delete Nightly build" }))
        .expectNone()
        .click(HtmlLocator.role("button", { name: "Keep Nightly build" }))
        .click(HtmlLocator.role("button", { name: "Delete Nightly build" }))
        .click(HtmlLocator.role("button", { name: "Confirm delete Nightly build" }))
        .expectExact(DeleteAutomation.make({ id: automation.id, name: automation.name }))
        .resolve(
          DeleteAutomation,
          OverviewMessage.SucceededDeleteAutomation({ id: automation.id, name: automation.name }),
        )
        .loaded("automations", [])
        .expect(HtmlLocator.role("status"))
        .toHaveText("Deleted Nightly build.")
        .expect(Locator.text("No automations yet"))
        .toExist();
    }),
  );

  it.effect("copies the absolute webhook URL and shows it", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene();
      const url = `https://auto.example/hooks/${automation.id}`;
      s.click(HtmlLocator.role("button", { name: "Copy webhook URL of Nightly build" }))
        .expectExact(CopyHookUrl.make({ automationId: automation.id }))
        .resolve(CopyHookUrl, OverviewMessage.CopiedHookUrl({ url, copied: true }))
        .expect(HtmlLocator.role("status"))
        .toHaveText(`Copied the webhook URL ${url}.`);
    }),
  );

  it.effect("runs an automation now with the form, then selects the queued run", () =>
    Effect.gen(function* () {
      const queued = testRun({ status: "queued" });
      const s = yield* loadedScene();
      s.click(HtmlLocator.role("button", { name: "Run now: Nightly build" }))
        .expect(HtmlLocator.role("button", { name: "Run now: Nightly build" }))
        .toHaveAttribute("aria-expanded", "true")
        .childEmit(
          RunNowForm,
          automation.id,
          RunNowFormEvents.Queued({ response: { delivery: testDelivery(queued), run: queued } }),
        )
        .expectExact(patched(home, { run: queued.id }))
        .resolve(Router.PatchSearch, "navigated")
        .props({ route: selecting(queued) })
        .loaded("run", followed(queued, [], false))
        .expect(HtmlLocator.role("status"))
        .toHaveText("Run queued.")
        .expect(HtmlLocator.role("button", { name: "Run now: Nightly build" }))
        .toHaveAttribute("aria-expanded", "false")
        .expect(Locator.text("Waiting for output…"))
        .toExist();
    }),
  );

  it.effect("filters the runs by automation and selects one, through the URL", () =>
    Effect.gen(function* () {
      const run = testRun({ status: "succeeded" });
      const filtered = AppRoute.Overview({ search: { automation: automation.id } });
      const s = yield* loadedScene([run]);
      s.change(HtmlLocator.label("Filter by automation"), automation.id)
        .expectExact(patched(home, { automation: automation.id, run: undefined }))
        .resolve(Router.PatchSearch, "navigated")
        .props({ route: filtered })
        .loaded("runs", [run])
        // Filtered, the run strips read every automation's recent runs from their own query.
        .loaded("recentRuns", [run])
        .expect(Locator.attr("data-strip-status", "succeeded"))
        .toExist()
        .expect(HtmlLocator.label("Filter by automation"))
        .toHaveValue(automation.id)
        .expect(runLink(run))
        .toHaveAttributes({
          href: `/?automation=${automation.id}&run=${run.id}`,
          "aria-current": false,
        })
        .props({ route: AppRoute.Overview({ search: { automation: automation.id, run: run.id } }) })
        .expect(runLink(run))
        .toHaveAttribute("aria-current", "true")
        .loaded("run", followed(run));
    }),
  );

  it.effect("shows a selected run's logs by stream, its error and its event", () =>
    Effect.gen(function* () {
      const failed = testRun({
        status: "failed",
        exitCode: 1,
        error: "workflow exited with code 1",
      });
      const s = yield* loadedScene([failed], selecting(failed));
      s.expect(Locator.text("Loading run…"))
        .toExist()
        .loaded(
          "run",
          followed(failed, [
            testLogChunk(1, "hello from workflow\n"),
            testLogChunk(2, "boom\n", "stderr"),
          ]),
        )
        .expect(runLink(failed))
        .toHaveAttribute("aria-current", "true")
        .expect(HtmlLocator.role("heading", { name: "Run detail" }))
        .toExist()
        .expect(Locator.text("hello from workflow"))
        .toExist()
        .expect(Locator.text("boom"))
        .toHaveAttribute("data-stream", "stderr")
        .expect(Locator.text("workflow exited with code 1"))
        .toExist()
        .expect(Locator.text('"name": "auto"'))
        .toExist()
        .expect(Locator.text("1 of 3"))
        .toExist()
        .expect(Locator.text("1.25 s"))
        .toExist();
    }),
  );

  it.effect("cancels a running run", () =>
    Effect.gen(function* () {
      const running = testRun({ status: "running" });
      const s = yield* loadedScene([running], selecting(running));
      s.loaded("run", followed(running, [], false))
        .expect(HtmlLocator.role("heading", { name: "Logs (live)" }))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Cancel" }))
        .expectExact(CancelRun.make({ id: running.id }))
        .resolve(
          CancelRun,
          OverviewMessage.SucceededCancelRun({
            run: testRun({ status: "running", cancelRequested: true }),
          }),
        )
        .loaded("run", followed(testRun({ status: "running", cancelRequested: true }), [], false))
        .expect(HtmlLocator.role("status"))
        .toHaveText("Cancel requested.")
        .expect(HtmlLocator.role("button", { name: "Cancelling…" }))
        .toBeDisabled();
    }),
  );

  it.effect("retries a finished run and selects the new one", () =>
    Effect.gen(function* () {
      const failed = testRun({ status: "failed", exitCode: 1 });
      const retried = testRun({ id: "run_00000000000000000000000001", status: "queued" });
      const s = yield* loadedScene([failed], selecting(failed));
      s.loaded("run", followed(failed))
        .click(HtmlLocator.role("button", { name: "Retry" }))
        .expectExact(RetryRun.make({ id: failed.id }))
        .resolve(RetryRun, OverviewMessage.SucceededRetryRun({ run: retried }))
        .expectExact(patched(selecting(failed), { run: retried.id }))
        .resolve(Router.PatchSearch, "navigated")
        .props({ route: selecting(retried) })
        // The retried run's detail, with its Retry, is not shown under the new selection.
        .expect(Locator.text("Loading run…"))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Retry" }))
        .toBeAbsent()
        .loaded("runs", [retried, failed])
        .loaded("run", followed(retried, [], false))
        .expect(HtmlLocator.role("status"))
        .toHaveText("Retry queued.")
        .expect(Locator.text(retried.id))
        .toExist();
    }),
  );

  it.effect("shows why a run could not be cancelled while that run is selected", () =>
    Effect.gen(function* () {
      const running = testRun({ status: "running" });
      const other = testRun({ id: "run_00000000000000000000000001", status: "running" });
      const s = yield* loadedScene([running, other], selecting(running));
      s.loaded("run", followed(running, [], false))
        .click(HtmlLocator.role("button", { name: "Cancel" }))
        .resolve(
          CancelRun,
          OverviewMessage.FailedCancelRun({ id: running.id, reason: "server down" }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("server down")
        .props({ route: selecting(other) })
        .loaded("run", followed(other, [], false))
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent();
    }),
  );
});
