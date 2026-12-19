/**
 * Shared secrets: the list with what uses each one and when it was last used,
 * create, rotate the value, edit the description, delete (confirmed, and
 * refused while an automation uses it). Values go to the API and are never
 * shown.
 */
import { Layer } from "effect";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { ListAutomations } from "../../automations/ListAutomations.ts";
import { ListSecrets } from "../../secrets/ListSecrets.ts";
import { DeleteSecret } from "./commands.ts";
import { SecretsView } from "./secretViews.ts";
import { initModel, SecretsMessage, SecretsModel } from "./SecretsModel.ts";

/**
 * What a create, a save or a delete posts. One toast per secret (its id, or
 * its name once deleted): a newer change to it replaces the older one.
 */
export const secretToast = (key: string, title: string) =>
  toast.success({ id: `secret-${key}`, title });

/** The page as defined, requiring its Command and queries. Tests resolve them by hand. */
export const SecretsPageNoDeps = Html.component({
  name: "SecretsPage",
  model: SecretsModel,
  message: SecretsMessage,
  queries: {
    secrets: { query: ListSecrets, args: () => ({}) },
    /** To name the automations a secret is used by. */
    automations: { query: ListAutomations, args: () => ({}) },
  },
}).make({
  init: () => initModel(),
  update: {
    CreatedSecret: ($, { secret }) =>
      $.send(ToastProvider, secretToast(secret.id, `Created secret ${secret.name}`)),
    ClickedRotate: ($, { id }) => $.evolve({ editing: { id, mode: "rotate" } }),
    ClickedEditDescription: ($, { id }) => $.evolve({ editing: { id, mode: "describe" } }),
    SavedSecretEditor: ($, { secret }) =>
      $.send(
        ToastProvider,
        secretToast(
          secret.id,
          $.model.editing?.mode === "rotate"
            ? `Rotated ${secret.name}`
            : `Updated the description of ${secret.name}`,
        ),
      ).evolve({ editing: null }),
    RequestedCloseSecretEditor: ($) => $.evolve({ editing: null }),
    ClickedDeleteSecret: ($, { id }) => $.evolve({ confirmingDelete: id, deleteError: null }),
    ClickedKeepSecret: ($) => $.evolve({ confirmingDelete: null }),
    ConfirmedDeleteSecret: ($, { id, name }) =>
      $.evolve({ confirmingDelete: null }).run(DeleteSecret.make({ id, name })),
    SucceededDeleteSecret: ($, { name }) =>
      $.send(ToastProvider, secretToast(name, `Deleted ${name}`)),
    FailedDeleteSecret: ($, { id, reason, inUse }) =>
      $.evolve({ deleteError: { id, reason, inUse } }),
  },
  head: () => [Head.title("Secrets")],
  view: (h, model) =>
    SecretsView(h, model, { secrets: h.queries.secrets, automations: h.queries.automations }),
});

/** The page with its Commands and queries provided; they need `AutoClient`. */
export const SecretsPage = SecretsPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(ListSecrets.layer, ListAutomations.layer, DeleteSecret.layer)),
);
