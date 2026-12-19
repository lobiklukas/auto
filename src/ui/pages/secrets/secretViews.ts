/** The secrets page's view: the list with each secret's inline editor, and the create form. */
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Loading, PageHeader, ruledListClass } from "@/components/layout";
import { nameOfAutomation } from "@/components/ListDetailSection";
import { Alert, Notice } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Icon } from "@/components/ui/icon";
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

/** An automation's name in a row's meta line. */
const userChipClass =
  "inline-flex h-5 max-w-48 items-center truncate rounded-sm border border-border bg-raised px-1.5 text-[11px] text-foreground";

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
      variant: "ghost",
      size: "icon-sm",
      props: { type: "button", disabled: deleting },
      onPress: SecretsMessage.ClickedDeleteSecret({ id: secret.id }),
    })
      .class("hover:bg-destructive/10 hover:text-destructive")
      .attr("aria-label", `Delete ${secret.name}`)
      .attr("title", deleting ? "Deleting…" : "Delete")
      .children(
        deleting
          ? Icon(h, "loader").class("size-4 animate-spin")
          : Icon(h, "trash").class("size-4"),
      ),
  ];
};

const RowActions = (h: H, model: SecretsModel, secret: Secret) => {
  const editingMode = model.editing?.id === secret.id ? model.editing.mode : null;
  return h.div.class("flex shrink-0 items-center gap-1").children(
    Button(h, {
      variant: "outline",
      size: "sm",
      props: { type: "button" },
      onPress: SecretsMessage.ClickedRotate({ id: secret.id }),
    })
      .class("mr-1")
      .attr("aria-label", `Rotate ${secret.name}`)
      .attr("aria-expanded", editingMode === "rotate" ? "true" : "false")
      .children(Icon(h, "rotate").class("size-3.5"), "Rotate"),
    Button(h, {
      variant: "ghost",
      size: "icon-sm",
      props: { type: "button" },
      onPress: SecretsMessage.ClickedEditDescription({ id: secret.id }),
    })
      .attr("aria-label", `Edit description of ${secret.name}`)
      .attr("title", "Edit description")
      .attr("aria-expanded", editingMode === "describe" ? "true" : "false")
      .children(Icon(h, "pencil").class("size-4")),
    ...DeleteControls(h, model, secret),
  );
};

/** Used by, last used and updated, on one line under the description. */
const SecretMeta = (h: H, secret: Secret, users: ReadonlyArray<string>) =>
  h.div
    .class(
      "col-start-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground sm:col-[2/-1]",
    )
    .children(
      h.span
        .class("flex min-w-0 flex-wrap items-center gap-1.5")
        .children(
          h.span.class("text-faint").children("Used by"),
          users.length === 0
            ? h.span.children("No automation")
            : users.map((user) => h.span.class(userChipClass).attr("title", user).children(user)),
        ),
      h.span
        .class("flex items-center gap-1.5")
        .children(
          h.span.class("text-faint").children("Last used"),
          h.span
            .class("font-mono tabular-nums")
            .children(secret.lastUsedAt === null ? "never" : formatTimestamp(secret.lastUsedAt)),
        ),
      h.span
        .class("flex items-center gap-1.5")
        .children(
          h.span.class("text-faint").children("Updated"),
          h.span.class("font-mono tabular-nums").children(formatTimestamp(secret.updatedAt)),
        ),
    );

const SecretRow = (
  h: H,
  model: SecretsModel,
  automations: ReadonlyArray<Automation>,
  secret: Secret,
) => {
  const users = secret.usedBy.map(nameOfAutomation(automations));
  const deleteError = model.deleteError?.id === secret.id ? model.deleteError : null;
  // Mobile: name, meta, then actions; from sm the actions sit right of the name.
  return h.article
    .class(
      "grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 gap-y-2 px-4 py-4 sm:grid-cols-[1.75rem_minmax(0,1fr)_auto]",
    )
    .children(
      h.span
        .class(
          "col-start-1 row-start-1 mt-px flex size-7 items-center justify-center rounded-md border border-border bg-raised text-muted-foreground",
        )
        .children(Icon(h, "key").class("size-3.5")),
      h.div
        .class("col-start-2 row-start-1 min-w-0")
        .children(
          h.h3
            .class("flex min-h-7 items-center font-mono text-[13px] font-medium break-all")
            .children(secret.name),
          secret.description !== "" &&
            h.p.class("text-[13px] text-muted-foreground").children(secret.description),
        ),
      SecretMeta(h, secret, users),
      h.div
        .class("col-start-2 pt-1 sm:col-start-3 sm:row-start-1 sm:pt-0")
        .children(RowActions(h, model, secret)),
      deleteError !== null &&
        h.div
          .class("col-span-full mt-1 sm:col-[2/-1]")
          .children(
            Alert(h).children(
              deleteError.inUse
                ? `${secret.name} is used by ${users.length === 0 ? "an automation" : users.join(", ")}: remove it from them first.`
                : deleteError.reason,
            ),
          ),
      model.editing?.id === secret.id &&
        h.div.class("col-span-full mt-1 sm:col-[2/-1]").children(
          SecretEditor(h, {
            key: `${secret.id}-${model.editing.mode}`,
            props: { secret, mode: model.editing.mode },
            onEmit: {
              Saved: ({ secret }) => SecretsMessage.SavedSecretEditor({ secret }),
              RequestedClose: () => SecretsMessage.RequestedCloseSecretEditor(),
            },
          }),
        ),
    );
};

const SecretList = (h: H, model: SecretsModel, data: SecretsData) => {
  if (AsyncResult.isInitial(data.secrets)) {
    return Loading(h, "Loading secrets…");
  }
  const secrets = AsyncResult.getOrElse(data.secrets, () => []);
  if (secrets.length === 0) {
    return Empty(h).children(
      Empty.Header(h).children(
        Empty.Media(h, { variant: "icon" }).children(Icon(h, "key")),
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
    .class(ruledListClass)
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
    .class("flex flex-col")
    .children(
      PageHeader(h, {
        title: "Secrets",
        description:
          "Values are encrypted on the server and only handed to the runs that use them; they are never shown again.",
      }),
      h.div.class("grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]").children(
        h.div
          .class("flex min-w-0 flex-col gap-3")
          .children(
            model.notice !== null && Notice(h).children(model.notice),
            secretsError !== null && Alert(h).children(secretsError),
            SecretList(h, model, data),
          ),
        h.aside.class("min-w-0 lg:sticky lg:top-20").children(
          NewSecretForm(h, {
            onEmit: { Created: ({ secret }) => SecretsMessage.CreatedSecret({ secret }) },
          }),
        ),
      ),
    );
};
