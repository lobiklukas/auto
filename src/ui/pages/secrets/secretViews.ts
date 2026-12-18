/** The secrets page's view: the list with each secret's inline editor, and the create form. */
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { nameOfAutomation } from "@/components/ListDetailSection";
import { Alert, Notice } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { formatTimestamp } from "@/lib/format";
import { failureMessage } from "@/lib/results";
import type { AutoClientError } from "../../../client/AutoClient.ts";
import type { Automation } from "../../../domain/Automation.ts";
import type { Secret } from "../../../domain/Secret.ts";
import { DeleteSecret } from "./commands.ts";
import { NewSecretForm } from "./NewSecretForm.ts";
import { SecretEditor } from "./SecretEditor.ts";
import { SecretsMessage, type SecretsModel } from "./SecretsModel.ts";

type H = Html.H<SecretsMessage>;

/** What the page's queries hold. */
export type SecretsData = {
  readonly secrets: AsyncResult.AsyncResult<ReadonlyArray<Secret>, AutoClientError>;
  readonly automations: AsyncResult.AsyncResult<ReadonlyArray<Automation>, AutoClientError>;
};

/** Delete asks first: a deleted value cannot be brought back. */
const DeleteControls = (h: H, model: SecretsModel, secret: Secret) => {
  if (model.confirmingDelete === secret.id) {
    return [
      Button(h, {
        variant: "destructive",
        size: "sm",
        props: { type: "button" },
        onPress: SecretsMessage.ConfirmedDeleteSecret({ id: secret.id, name: secret.name }),
      })
        .attr("aria-label", `Confirm delete ${secret.name}`)
        .children("Confirm delete"),
      Button(h, {
        variant: "ghost",
        size: "sm",
        props: { type: "button" },
        onPress: SecretsMessage.ClickedKeepSecret(),
      })
        .attr("aria-label", `Keep ${secret.name}`)
        .children("Keep"),
    ];
  }
  const deleting = h.isRunning(DeleteSecret, { id: secret.id });
  return [
    Button(h, {
      variant: "destructive",
      size: "sm",
      props: { type: "button", disabled: deleting },
      onPress: SecretsMessage.ClickedDeleteSecret({ id: secret.id }),
    })
      .attr("aria-label", `Delete ${secret.name}`)
      .children(deleting ? "Deleting…" : "Delete"),
  ];
};

const SecretRow = (
  h: H,
  model: SecretsModel,
  automations: ReadonlyArray<Automation>,
  secret: Secret,
) => {
  const users = secret.usedBy.map(nameOfAutomation(automations));
  const deleteError = model.deleteError?.id === secret.id ? model.deleteError : null;
  return h.article
    .class("flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-card")
    .children(
      h.div.class("flex flex-wrap items-start justify-between gap-3").children(
        h.div
          .class("min-w-0")
          .children(
            h.h3.class("font-mono text-sm font-medium").children(secret.name),
            secret.description !== "" &&
              h.p.class("mt-1 text-sm text-muted-foreground").children(secret.description),
          ),
        h.div.class("flex flex-wrap gap-2").children(
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { type: "button" },
            onPress: SecretsMessage.ClickedRotate({ id: secret.id }),
          })
            .attr("aria-label", `Rotate ${secret.name}`)
            .children("Rotate"),
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { type: "button" },
            onPress: SecretsMessage.ClickedEditDescription({ id: secret.id }),
          })
            .attr("aria-label", `Edit description of ${secret.name}`)
            .children("Edit description"),
          ...DeleteControls(h, model, secret),
        ),
      ),
      h.dl
        .class("grid grid-cols-2 gap-x-4 gap-y-1 text-sm")
        .children(
          h.dt.class("text-muted-foreground").children("Used by"),
          h.dd.children(users.length === 0 ? "No automation" : users.join(", ")),
          h.dt.class("text-muted-foreground").children("Last used"),
          h.dd
            .class("font-mono")
            .children(secret.lastUsedAt === null ? "never" : formatTimestamp(secret.lastUsedAt)),
          h.dt.class("text-muted-foreground").children("Updated"),
          h.dd.class("font-mono").children(formatTimestamp(secret.updatedAt)),
        ),
      deleteError !== null &&
        Alert(h).children(
          deleteError.inUse
            ? `${secret.name} is used by ${users.length === 0 ? "an automation" : users.join(", ")}: remove it from them first.`
            : deleteError.reason,
        ),
      model.editing?.id === secret.id &&
        SecretEditor(h, {
          key: `${secret.id}-${model.editing.mode}`,
          props: { secret, mode: model.editing.mode },
          onEmit: {
            Saved: ({ secret }) => SecretsMessage.SavedSecretEditor({ secret }),
            RequestedClose: () => SecretsMessage.RequestedCloseSecretEditor(),
          },
        }),
    );
};

const SecretList = (h: H, model: SecretsModel, data: SecretsData) => {
  if (AsyncResult.isInitial(data.secrets)) {
    return h.p.class("text-sm text-muted-foreground").children("Loading secrets…");
  }
  const secrets = AsyncResult.getOrElse(data.secrets, () => []);
  if (secrets.length === 0) {
    return Empty(h).children(
      Empty.Header(h).children(
        Empty.Title(h).children("No secrets yet"),
        Empty.Description(h).children(
          "Create a secret, then choose it in an automation's form to hand it to its runs.",
        ),
      ),
    );
  }
  // Without the automations, a secret's users show as ids.
  const automations = AsyncResult.getOrElse(data.automations, () => []);
  return h.ul
    .attr("aria-label", "Secret list")
    .class("flex flex-col gap-3")
    .children(
      secrets.map((secret) =>
        h.li.key(secret.id).children(SecretRow(h, model, automations, secret)),
      ),
    );
};

export const SecretsView = (h: H, model: SecretsModel, data: SecretsData) => {
  const secretsError = failureMessage(data.secrets);
  return h.section
    .attr("aria-label", "Secrets")
    .class("flex flex-col gap-4")
    .children(
      h.h2.class("text-lg font-medium").children("Secrets"),
      h.p
        .class("max-w-2xl text-sm text-muted-foreground")
        .children(
          "Values are encrypted on the server and only handed to the runs that use them; they are never shown again.",
        ),
      model.notice !== null && Notice(h).children(model.notice),
      secretsError !== null && Alert(h).children(secretsError),
      h.div.class("grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]").children(
        h.div.children(SecretList(h, model, data)),
        h.div.children(
          NewSecretForm(h, {
            onEmit: { Created: ({ secret }) => SecretsMessage.CreatedSecret({ secret }) },
          }),
        ),
      ),
    );
};
