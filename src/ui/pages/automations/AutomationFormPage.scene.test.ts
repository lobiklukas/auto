import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { Command, Router } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { AutoClientError } from "../../../client/AutoClient.ts";
import { testAutomation } from "../../../domain/testing.ts";
import { AppRoute } from "../../routes.ts";
import { AutomationForm } from "./AutomationForm.ts";
import { AutomationFormEvents } from "./AutomationFormModel.ts";
import { AutomationFormPageNoDeps } from "./AutomationFormPage.ts";

const automation = testAutomation();
const toOverview = Router.navigable(AppRoute).Overview.push().pipe(Command.asNoop);

describe("AutomationFormPage", () => {
  it.effect("reads the automation it edits, then goes back to the automations once saved", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AutomationFormPageNoDeps, { automationId: automation.id });
      s.expect(Locator.text("Loading automation…"))
        .toExist()
        .loaded("automation", automation)
        .expect(Locator.text("Loading automation…"))
        .toBeAbsent()
        .childEmit(
          AutomationForm,
          `${automation.id}@${automation.updatedAt}`,
          AutomationFormEvents.Saved(),
        )
        .expectExact(toOverview)
        .resolve(Router.Push, "navigated");
    }),
  );

  it.effect("says why the automation could not be read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AutomationFormPageNoDeps, { automationId: automation.id });
      s.loadFailed(
        "automation",
        new AutoClientError({ message: "automation not found", status: 404, code: "NotFound" }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("automation not found");
    }),
  );
});
