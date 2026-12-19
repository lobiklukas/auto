import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { Command, Router } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { AutoClientError } from "../../../client/AutoClient.ts";
import { testAutomation } from "../../../domain/testing.ts";
import { toast, ToastProvider } from "../../components/ui/sonner.ts";
import { AppRoute } from "../../routes.ts";
import { AutomationForm } from "./AutomationForm.ts";
import { AutomationFormEvents } from "./AutomationFormModel.ts";
import { AutomationFormPageNoDeps } from "./AutomationFormPage.ts";

const automation = testAutomation();
const toAutomation = Router.navigable(AppRoute)
  .Automation.push({ params: { id: automation.id } })
  .pipe(Command.asNoop);

describe("AutomationFormPage", () => {
  it.effect("creates an automation, toasts it and goes to its page", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AutomationFormPageNoDeps, { automationId: null });
      s.expect(HtmlLocator.role("heading", { name: "New automation" }))
        .toExist()
        .childEmit(AutomationForm, "new", AutomationFormEvents.Saved({ automation }))
        .sent(
          ToastProvider,
          toast.success({ id: `saved-${automation.id}`, title: `Created ${automation.name}` }),
        )
        .expectExact(toAutomation)
        .resolve(Router.Push, "navigated");
    }),
  );

  it.effect("reads the automation it edits, then toasts it and goes to its page once saved", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AutomationFormPageNoDeps, { automationId: automation.id });
      s.expect(HtmlLocator.role("heading", { name: "Edit automation" }))
        .toExist()
        .expect(Locator.text("Loading automation…"))
        .toExist()
        .loaded("automation", automation)
        .expect(Locator.text("Loading automation…"))
        .toBeAbsent()
        .childEmit(
          AutomationForm,
          `${automation.id}@${automation.updatedAt}`,
          AutomationFormEvents.Saved({ automation }),
        )
        .sent(
          ToastProvider,
          toast.success({ id: `saved-${automation.id}`, title: `Saved ${automation.name}` }),
        )
        .expectExact(toAutomation)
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
