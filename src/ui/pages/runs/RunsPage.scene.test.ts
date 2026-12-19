import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { Command, Component, Router } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { ToggleGroup, ToggleGroupEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";
import { AutoClientError } from "../../../client/AutoClient.ts";
import { testAutomation, testRun } from "../../../domain/testing.ts";
import { AppRoute } from "../../routes.ts";
import { RefreshRuns } from "../../runs/ListRuns.ts";
import { RunsPageNoDeps, type RunsRoute } from "./RunsPage.ts";

const automation = testAutomation();
const all = AppRoute.Runs({ search: {} });

/** What the page writes to the URL; the Router answers with the new route as props. */
const patched = (route: RunsRoute, patch: Router.SearchPatch<RunsRoute>) =>
  Router.patchSearch(AppRoute, route, patch).pipe(Command.asNoop);

const sceneAt = (route: RunsRoute) =>
  Effect.map(HtmlScene.make(RunsPageNoDeps, { route }), (s) =>
    s.loaded("automations", [automation]),
  );

describe("RunsPage", () => {
  it.effect("lists the runs with their automation, each linking to its run", () =>
    Effect.gen(function* () {
      const failed = testRun({ status: "failed" });
      const s = yield* sceneAt(all);
      s.expect(HtmlLocator.role("heading", { level: 1, name: "Runs" }))
        .toExist()
        .expect(Locator.text("Loading runs…"))
        .toExist()
        .loaded("runs", [failed])
        .expect(Locator.text("1 run, newest first."))
        .toExist()
        .expect(HtmlLocator.role("table", { name: "Runs" }))
        .toExist()
        .expect(Locator.text("Nightly build"))
        .toExist()
        .expect(Locator.attr("data-run-id", failed.id))
        .toHaveAttribute("href", `/runs/${failed.id}`)
        .expect(Locator.attr("data-status", "failed"))
        .toHaveText("Failed");
    }),
  );

  it.effect("writes the automation and status filters to the URL", () =>
    Effect.gen(function* () {
      const byAutomation = AppRoute.Runs({ search: { automation: automation.id } });
      const failedOnly = AppRoute.Runs({ search: { automation: automation.id, status: "failed" } });
      const s = yield* sceneAt(all);
      s.loaded("runs", [])
        .expect(Locator.text("No runs yet"))
        .toExist()
        .change(HtmlLocator.label("Filter by automation"), automation.id)
        .expectExact(patched(all, { automation: automation.id }))
        .resolve(Router.PatchSearch, "navigated")
        .props({ route: byAutomation })
        .loaded("runs", [])
        .expect(HtmlLocator.label("Filter by automation"))
        .toHaveValue(automation.id)
        .childEmit(ToggleGroup, ToggleGroupEvents.Toggled({ value: ["failed"] }))
        .expectExact(patched(byAutomation, { status: "failed" }))
        .resolve(Router.PatchSearch, "navigated")
        .props({ route: failedOnly })
        .loaded("runs", [])
        .expect(HtmlLocator.role("button", { name: "Failed" }))
        .toHaveAttribute("aria-pressed", "true")
        .expect(Locator.text("No runs match these filters"))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "Clear filters" }))
        .toHaveAttribute("href", "/runs")
        // Pressing the pressed status again goes back to every status.
        .childEmit(ToggleGroup, ToggleGroupEvents.Toggled({ value: [] }))
        .expectExact(patched(failedOnly, { status: undefined }))
        .resolve(Router.PatchSearch, "navigated")
        .change(HtmlLocator.label("Filter by automation"), "")
        .expectExact(patched(failedOnly, { automation: undefined }))
        .resolve(Router.PatchSearch, "navigated");
    }),
  );

  it.effect("refreshes, and says when the runs can't be read", () =>
    Effect.gen(function* () {
      const s = yield* sceneAt(all);
      s.loadFailed(
        "runs",
        new AutoClientError({ message: "server down", status: 503, code: "Unavailable" }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Couldn't read the runs: server down")
        .click(HtmlLocator.role("button", { name: "Refresh" }))
        .expectHas(RefreshRuns.make())
        .expect(HtmlLocator.role("button", { name: "Refreshing…" }))
        .toBeDisabled()
        .resolve(RefreshRuns, Component.noop)
        .loaded("runs", [])
        .expect(HtmlLocator.role("button", { name: "Refresh" }))
        .toBeDisabled(false);
    }),
  );
});
