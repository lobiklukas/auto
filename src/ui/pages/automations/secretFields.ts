/**
 * The secrets an automation receives: every shared secret with a checkbox,
 * and for a chosen one the env variable it is set as (its name by default).
 * Values are never shown; only names and descriptions are.
 */
import { inputClass } from "@/components/ui/input";
import { AppRoute } from "../../routes.ts";
import { AutomationFormMessage, type AutomationFormModel } from "./AutomationFormModel.ts";
import { Group, type H } from "./formFields.ts";

/** The listed secrets, then any binding to a secret the list lacks (deleted meanwhile). */
const secretChoices = (model: AutomationFormModel) => {
  const listed = model.secrets.map((secret) => ({
    name: secret.name,
    description: secret.description,
  }));
  const missing = model.rows.bindings
    .filter((binding) => !model.secrets.some((secret) => secret.name === binding.secret))
    .map((binding) => ({ name: binding.secret, description: "This secret no longer exists." }));
  return [...listed, ...missing];
};

export const SecretBindings = (h: H, model: AutomationFormModel) => {
  const choices = secretChoices(model);
  return Group(
    h,
    "Secrets",
    model.secretsError !== null &&
      h.p.attr("role", "alert").class("text-sm text-destructive").children(model.secretsError),
    choices.length === 0
      ? h.p
          .class("text-sm text-muted-foreground")
          .children(
            "No secrets yet. Create them on the ",
            h.a.class("underline").attr("href", AppRoute.Secrets.href()).children("Secrets page"),
            ".",
          )
      : h.ul.class("flex flex-col gap-2").children(
          choices.map((choice) => {
            const binding = model.rows.bindings.find((row) => row.secret === choice.name);
            const checkboxId = `secret-${choice.name}`;
            const hasDescription = choice.description !== "";
            return h.li
              .key(choice.name)
              .class("grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]")
              .children(
                h.div.class("flex min-w-0 items-start gap-2").children(
                  h.input
                    .id(checkboxId)
                    .attr("type", "checkbox")
                    .class("mt-0.5 size-4 accent-primary")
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
                  h.div
                    .class("min-w-0 text-sm")
                    .children(
                      h.label.attr("for", checkboxId).class("font-mono").children(choice.name),
                      hasDescription &&
                        h.p
                          .id(`${checkboxId}-description`)
                          .class("text-xs text-muted-foreground")
                          .children(choice.description),
                    ),
                ),
                binding !== undefined &&
                  h.input
                    .class(inputClass)
                    .attrs({
                      "aria-label": `Env name for ${choice.name}`,
                      placeholder: choice.name,
                    })
                    .value(binding.env)
                    .on("input", ({ value }) =>
                      AutomationFormMessage.UpdatedBindingEnv({ secret: choice.name, value }),
                    ),
              );
          }),
        ),
  );
};
