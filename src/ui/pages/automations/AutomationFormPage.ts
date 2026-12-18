/**
 * The page of the automation form: a new automation, or the one to edit once
 * it is read. Saving goes back to the automations.
 */
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { failureMessage } from "@/lib/results";
import { AutomationId } from "../../../domain/Ids.ts";
import { GetAutomation } from "../../automations/GetAutomation.ts";
import { AppRoute } from "../../routes.ts";
import { AutomationForm } from "./AutomationForm.ts";

const AppNavigation = Router.navigable(AppRoute);

export const AutomationFormPageMessage = UiSchema.TaggedEnum({ SavedAutomationForm: {} });

/** The page as defined, requiring its query. Tests resolve it by hand. */
export const AutomationFormPageNoDeps = Html.component({
  name: "AutomationFormPage",
  /** The automation to edit; null creates one. */
  props: Schema.Struct({ automationId: Schema.NullOr(AutomationId) }),
  model: Schema.Struct({}),
  message: AutomationFormPageMessage,
  queries: {
    automation: {
      query: GetAutomation,
      args: ({ props }) => (props.automationId === null ? undefined : { id: props.automationId }),
    },
  },
}).make({
  init: () => ({}),
  update: {
    SavedAutomationForm: ($) => $.run(AppNavigation.Overview.push().pipe(Command.asNoop)),
  },
  head: ($) => [Head.title($.props.automationId === null ? "New automation" : "Edit automation")],
  view: (h) => {
    const onEmit = { Saved: () => AutomationFormPageMessage.SavedAutomationForm() };
    const id = h.props.automationId;
    if (id === null) {
      return AutomationForm(h, { key: "new", props: { automation: null }, onEmit });
    }
    const loaded = AsyncResult.value(h.queries.automation);
    // Keyed by the automation's version: a refetch that finds it unchanged keeps what is
    // being typed, and a newer one (a stale cached copy, then the server's) starts over.
    if (Option.isSome(loaded)) {
      const automation = loaded.value;
      return AutomationForm(h, {
        key: `${automation.id}@${automation.updatedAt}`,
        props: { automation },
        onEmit,
      });
    }
    const error = failureMessage(h.queries.automation);
    return h.section
      .class("flex flex-col gap-2")
      .children(
        h.h2.class("text-lg font-medium").children("Edit automation"),
        error === null
          ? h.p.class("text-sm text-muted-foreground").children("Loading automation…")
          : h.p.attr("role", "alert").class("text-sm text-destructive").children(error),
      );
  },
});

/** The page with its query provided; it needs `AutoClient`. */
export const AutomationFormPage = AutomationFormPageNoDeps.pipe(
  Component.provide(GetAutomation.layer),
);
