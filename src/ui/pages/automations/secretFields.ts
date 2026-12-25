/**
 * Choosing secrets: the bindings (a row each, with the env variable it is set
 * as, its name by default), the selects of the fields that name one, and a
 * sheet to create one in place. Values are never shown; only names and
 * descriptions are.
 */
import { ErrorAlert } from "@/components/feedback";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { describedBy } from "@/lib/fields";
import { Icon } from "@/lib/icon";
import { XIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { Secret } from "../../../domain/Secret.ts";
import { NewSecretForm } from "../secrets/NewSecretForm.ts";
import { bindingInputId } from "./automationFormState.ts";
import { AutomationFormMessage, type FormView, type SecretTarget } from "./AutomationFormModel.ts";
import {
  type Choice,
  Cluster,
  FieldHint,
  type H,
  KeyValueRows,
  Section,
  SelectField,
} from "./formFields.ts";

export type SecretChoice = {
  readonly name: string;
  readonly description: string;
  /** Chosen, but not among the listed secrets. */
  readonly missing: boolean;
};

const MISSING = "Not in the secret list: deleted, or the list did not load.";

/**
 * The listed secrets, then each `chosen` name the list lacks, so a control
 * always shows what it holds and sends.
 */
export const secretChoices = (
  secrets: ReadonlyArray<Secret>,
  chosen: ReadonlyArray<string>,
): ReadonlyArray<SecretChoice> => [
  ...secrets.map((secret) => ({
    name: secret.name,
    description: secret.description,
    missing: false,
  })),
  ...[...new Set(chosen)]
    .filter((name) => name !== "" && !secrets.some((secret) => secret.name === name))
    .map((name) => ({ name, description: MISSING, missing: true })),
];

/** The options of a secret select: `none` first, then the choices, a missing one marked. */
export const secretOptions = (
  secrets: ReadonlyArray<Secret>,
  selected: string,
  none: string,
): ReadonlyArray<Choice> => [
  { value: "", label: none },
  ...secretChoices(secrets, [selected]).map((choice) => ({
    value: choice.name,
    label: choice.missing ? `${choice.name} (missing)` : choice.name,
  })),
];

/** The choice that opens the "New secret" sheet; no secret can be named so. */
const NEW_SECRET = "+";

const newSecretChoice: Choice = { value: NEW_SECRET, label: "New secret…" };

/** A field that names a secret: choose one, or create it without leaving the form. */
export const SecretField = (
  h: H,
  view: FormView,
  options: {
    readonly field: Exclude<SecretTarget, "bindings">;
    readonly id: string;
    readonly label: string;
    readonly none: string;
    readonly hint?: string;
    readonly required?: boolean;
  },
) => {
  const { field, none, ...rest } = options;
  return SelectField(h, view, {
    ...rest,
    field,
    choices: [...secretOptions(view.secrets, view.model.form.values[field], none), newSecretChoice],
    onChoose: (value) =>
      value === NEW_SECRET
        ? AutomationFormMessage.RequestedNewSecret({ target: field })
        : AutomationFormMessage.UpdatedField({ field, value }),
  });
};

/** A bound secret: its name, the env variable it is set as, and Remove. */
const BindingRow = (h: H, view: FormView, choice: SecretChoice, env: string) => {
  const envId = bindingInputId(choice.name);
  const envError = view.rowErrors.get(envId) ?? null;
  const remove = `Remove ${choice.name}`;
  return h.li
    .key(choice.name)
    .class(
      "grid grid-cols-[minmax(0,1fr)_2rem] items-start gap-x-2 gap-y-1.5 @lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2rem]",
    )
    .children(
      h.div
        .class("flex min-w-0 flex-col justify-center @lg:min-h-8")
        .children(
          h.span
            .class("font-mono text-sm [overflow-wrap:anywhere] text-foreground")
            .children(choice.name),
          choice.description !== "" &&
            h.span
              .class(cn("text-xs", choice.missing ? "text-destructive" : "text-muted-foreground"))
              .children(choice.description),
        ),
      h.div.class("flex min-w-0 flex-col gap-1 max-@lg:col-start-1 max-@lg:row-start-2").children(
        h.div.class("flex min-w-0 items-center gap-2").children(
          h.span
            .attr("aria-hidden", "true")
            .class("shrink-0 text-sm text-muted-foreground")
            .children("as"),
          Input(h, {
            props: { value: env },
            onUpdate: ({ value }) =>
              AutomationFormMessage.UpdatedBindingEnv({ secret: choice.name, value }),
            class: "h-8 font-mono text-sm md:text-sm",
          }).attrs({
            id: envId,
            "aria-label": `Env name for ${choice.name}`,
            placeholder: choice.name,
            spellcheck: "false",
            autocomplete: "off",
            ...describedBy(envId, envError),
          }),
        ),
        FieldHint(h, envId, envError, undefined),
      ),
      Button(h, {
        variant: "ghost",
        size: "icon-sm",
        class: "size-8 text-muted-foreground",
        props: { type: "button" },
        onPress: AutomationFormMessage.ToggledSecret({ secret: choice.name, selected: false }),
      })
        .attrs({ "aria-label": remove, title: remove })
        .children(Icon(h, XIcon, { class: "size-3.5" })),
    );
};

/** What a run gets in its environment: the secrets bound to it, then plain variables. */
export const AccessFields = (h: H, view: FormView) => {
  const { bindings } = view.model.rows;
  const choices = secretChoices(
    view.secrets,
    bindings.map((binding) => binding.secret),
  );
  const bound = bindings.flatMap((binding) => {
    const choice = choices.find(({ name }) => name === binding.secret);
    return choice === undefined ? [] : [{ choice, env: binding.env }];
  });
  const free = choices.filter(({ name }) => !bindings.some(({ secret }) => secret === name));
  return Section(
    h,
    {
      id: "automation-access",
      title: "Secrets and variables",
      description: "Set in the environment of every run. Nothing else is shared with it.",
    },
    view.secretsError !== null && ErrorAlert(h).children(view.secretsError),
    Cluster(
      h,
      "Secrets",
      bound.length > 0 &&
        h.ul
          .attr("aria-label", "Bound secrets")
          .class("flex flex-col gap-2.5")
          .children(bound.map(({ choice, env }) => BindingRow(h, view, choice, env))),
      NativeSelect(h, {
        // Always back to its first choice: a picked secret becomes a row.
        value: "",
        onChange: ({ value }) =>
          value === NEW_SECRET
            ? AutomationFormMessage.RequestedNewSecret({ target: "bindings" })
            : AutomationFormMessage.ToggledSecret({ secret: value, selected: true }),
      })
        .attrs({ id: "add-secret", "aria-label": "Add a secret" })
        .children(
          [
            { value: "", label: "Add a secret" },
            ...free.map(({ name }) => ({ value: name, label: name })),
            newSecretChoice,
          ].map(({ value, label }) =>
            NativeSelectOption(h)
              .key(value)
              .attr("value", value)
              .selected(value === "")
              .children(label),
          ),
        ),
    ),
    Cluster(
      h,
      "Variables",
      KeyValueRows(h, view, {
        list: "env",
        noun: "Variable",
        columns: { key: "key", value: "value" },
        placeholders: { key: "KEY", value: "value" },
        add: "Add variable",
      }),
    ),
  );
};

/**
 * The form for a new secret, over the automation's: creating one keeps what is
 * typed, and puts it where it was asked for.
 */
export const NewSecretSheet = (h: H, target: SecretTarget | null) =>
  Sheet(h, {
    key: "new-secret",
    props: { open: target !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => AutomationFormMessage.RequestedCloseNewSecret(),
      Settled: () => undefined,
    },
    view: (sheet) =>
      target === null
        ? h.div.class("hidden")
        : SheetContent(h, sheet, {
            side: "right",
            class: "w-full border-border bg-card sm:max-w-md data-[side=right]:sm:max-w-md",
          }).children(
            SheetHeader(h, { class: "gap-1 border-b border-border px-5 py-4" }).children(
              SheetTitle(h, sheet, { class: "text-sm font-semibold" }).children("New secret"),
              SheetDescription(h, sheet, { class: "text-sm" }).children(
                "The value is write-only: you can rotate it later, never read it.",
              ),
            ),
            h.div.class("flex-1 overflow-y-auto px-5 pb-5").children(
              NewSecretForm(h, {
                key: target,
                props: { framed: false },
                onEmit: {
                  Created: ({ secret }) => AutomationFormMessage.CreatedSecret({ secret }),
                },
              }),
            ),
          ),
  });
