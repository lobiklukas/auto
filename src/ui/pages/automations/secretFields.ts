/**
 * Choosing secrets: the bindings (every shared secret with a checkbox, and
 * for a chosen one the env variable it is set as, its name by default) and
 * the trigger's secret selects. Values are never shown; only names and
 * descriptions are.
 */
import { describedBy, Description } from "@/lib/fields";
import { Alert } from "@/components/ui/alert";
import { checkboxClass, inputClass } from "@/components/ui/input";
import { ruledListClass } from "@/components/layout";
import { cn } from "@/lib/utils";
import type { Secret } from "../../../domain/Secret.ts";
import { AppRoute } from "../../routes.ts";
import { bindingInputId } from "./automationFormState.ts";
import { AutomationFormMessage, type FormView } from "./AutomationFormModel.ts";
import { type Choice, type H, Section } from "./formFields.ts";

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

export const SecretBindings = (h: H, view: FormView) => {
  const { bindings } = view.model.rows;
  const choices = secretChoices(
    view.secrets,
    bindings.map((binding) => binding.secret),
  );
  return Section(
    h,
    {
      id: "automation-secrets",
      title: "Secrets",
      description:
        "Each checked secret is set in the run's environment, under its own name unless you give another.",
    },
    view.secretsError !== null && Alert(h).children(view.secretsError),
    choices.length === 0
      ? h.p
          .class("text-[13px] text-muted-foreground")
          .children(
            "No secrets yet. Create them on the ",
            h.a
              .class("text-foreground underline")
              .attr("href", AppRoute.Secrets.href())
              .children("Secrets page"),
            ".",
          )
      : h.ul.class(cn(ruledListClass, "bg-background")).children(
          choices.map((choice) => {
            const binding = bindings.find((row) => row.secret === choice.name);
            const checkboxId = `secret-${choice.name}`;
            const envId = bindingInputId(choice.name);
            const envError = view.rowErrors.get(envId) ?? null;
            const hasDescription = choice.description !== "";
            return h.li
              .key(choice.name)
              .class(
                "grid items-start gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,15rem)]",
              )
              .children(
                h.div.class("flex min-w-0 items-start gap-3").children(
                  h.input
                    .id(checkboxId)
                    .attr("type", "checkbox")
                    .class(checkboxClass, "mt-0.5")
                    .attr(
                      "aria-describedby",
                      hasDescription ? `${checkboxId}-description` : undefined,
                    )
                    .checked(binding !== undefined)
                    .on("change", ({ checked }) =>
                      AutomationFormMessage.ToggledSecret({
                        secret: choice.name,
                        selected: checked,
                      }),
                    ),
                  h.div.class("flex min-w-0 flex-col gap-0.5").children(
                    h.label
                      .attr("for", checkboxId)
                      .class("cursor-pointer truncate font-mono text-[13px] text-foreground")
                      .children(choice.name),
                    hasDescription &&
                      h.p
                        .id(`${checkboxId}-description`)
                        .class(
                          cn(
                            "text-[13px]",
                            choice.missing ? "text-destructive" : "text-muted-foreground",
                          ),
                        )
                        .children(choice.description),
                  ),
                ),
                binding !== undefined &&
                  h.div.class("flex min-w-0 flex-col gap-1 max-sm:pl-7").children(
                    h.div.class("flex min-w-0 items-center gap-2").children(
                      h.span
                        .attr("aria-hidden", "true")
                        .class("shrink-0 font-mono text-xs text-muted-foreground")
                        .children("as"),
                      h.input
                        .id(envId)
                        .class(cn(inputClass, "h-8 font-mono text-[13px]"))
                        .attrs({
                          "aria-label": `Env name for ${choice.name}`,
                          placeholder: choice.name,
                          spellcheck: "false",
                          autocomplete: "off",
                          ...describedBy(envId, envError),
                        })
                        .value(binding.env)
                        .on("input", ({ value }) =>
                          AutomationFormMessage.UpdatedBindingEnv({ secret: choice.name, value }),
                        ),
                    ),
                    Description(h, envId, envError, undefined),
                  ),
              );
          }),
        ),
  );
};
