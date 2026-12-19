/**
 * The page of the automation form: a new automation, or the one to edit once
 * it is read. Saving goes back to the automations.
 */
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Loading, PageHeader } from "@/components/layout";
import { Alert } from "@/components/ui/alert";
import { buttonClass } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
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
  model: Schema.Null,
  message: AutomationFormPageMessage,
  queries: {
    automation: {
      query: GetAutomation,
      args: ({ props }) => (props.automationId === null ? undefined : { id: props.automationId }),
    },
  },
}).make({
  init: () => null,
  update: {
    SavedAutomationForm: ($) => $.run(AppNavigation.Overview.push().pipe(Command.asNoop)),
  },
  head: ($) => [Head.title($.props.automationId === null ? "New automation" : "Edit automation")],
  view: (h) => {
    const onEmit = { Saved: () => AutomationFormPageMessage.SavedAutomationForm() };
    const id = h.props.automationId;
    const loaded = id === null ? Option.none() : AsyncResult.value(h.queries.automation);
    const error = id === null ? null : failureMessage(h.queries.automation);
    return h.div.class("flex w-full max-w-3xl flex-col").children(
      PageHeader(h, {
        title: id === null ? "New automation" : "Edit automation",
        description:
          id === null
            ? "Point a workflow at a repository, then choose its environment, secrets and trigger."
            : "Change where the workflow runs from, its environment, its secrets and its trigger.",
        actions: [
          h.a
            .class(cn(buttonClass({ variant: "ghost", size: "sm" }), "max-sm:-ml-3"))
            .attr("href", AppRoute.Overview.href())
            .children(Icon(h, "arrowLeft"), "Back to the automations"),
        ],
      }),
      id === null
        ? AutomationForm(h, { key: "new", props: { automation: null }, onEmit })
        : // Keyed by the automation's version: a refetch that finds it unchanged keeps what is
          // being typed, and a newer one (a stale cached copy, then the server's) starts over.
          Option.isSome(loaded)
          ? AutomationForm(h, {
              key: `${loaded.value.id}@${loaded.value.updatedAt}`,
              props: { automation: loaded.value },
              onEmit,
            })
          : error === null
            ? Loading(h, "Loading automation…")
            : Alert(h).children(error),
    );
  },
});

/** The page with its query provided; it needs `AutoClient`. */
export const AutomationFormPage = AutomationFormPageNoDeps.pipe(
  Component.provide(GetAutomation.layer),
);
