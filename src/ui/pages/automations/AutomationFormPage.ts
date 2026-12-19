/**
 * The page of the automation form: a new automation, or the one to edit once
 * it is read. Saving toasts it and goes to the automation's page.
 */
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { Loading, PageHeader } from "@/components/layout";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { failureMessage } from "@/lib/results";
import { Automation } from "../../../domain/Automation.ts";
import { AutomationId } from "../../../domain/Ids.ts";
import { GetAutomation } from "../../automations/GetAutomation.ts";
import { AppRoute } from "../../routes.ts";
import { AutomationForm } from "./AutomationForm.ts";

const AppNavigation = Router.navigable(AppRoute);

export const AutomationFormPageMessage = UiSchema.TaggedEnum({
  SavedAutomationForm: { automation: Automation },
});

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
    SavedAutomationForm: ($, { automation }) =>
      $.send(
        ToastProvider,
        toast.success({
          id: `saved-${automation.id}`,
          title: `${$.props.automationId === null ? "Created" : "Saved"} ${automation.name}`,
        }),
      ).run(AppNavigation.Automation.push({ params: { id: automation.id } }).pipe(Command.asNoop)),
  },
  head: ($) => [Head.title($.props.automationId === null ? "New automation" : "Edit automation")],
  view: (h) => {
    const onEmit = {
      Saved: ({ automation }: { readonly automation: Automation }) =>
        AutomationFormPageMessage.SavedAutomationForm({ automation }),
    };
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
            : ErrorAlert(h).children(error),
    );
  },
});

/** The page with its query provided; it needs `AutoClient`. */
export const AutomationFormPage = AutomationFormPageNoDeps.pipe(
  Component.provide(GetAutomation.layer),
);
