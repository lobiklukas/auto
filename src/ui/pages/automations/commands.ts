/** The automation form page's Commands, each answered with an `AutomationFormMessage`. */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { AutoClient } from "../../../client/AutoClient.ts";
import { AutomationInput } from "../../../domain/Automation.ts";
import { AutomationId } from "../../../domain/Ids.ts";
import { AutomationFormMessage } from "./AutomationFormModel.ts";

export class LoadAutomation extends Command.Service<LoadAutomation>()(
  "auto/automationForm/LoadAutomation",
  { args: { id: AutomationId }, success: AutomationFormMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.getAutomation(id).pipe(
          Effect.match({
            onSuccess: (automation) =>
              AutomationFormMessage.SucceededLoadAutomation({ automation }),
            onFailure: (error) =>
              AutomationFormMessage.FailedLoadAutomation({ reason: error.message }),
          }),
        );
    }),
  );
}

export class LoadSecretChoices extends Command.Service<LoadSecretChoices>()(
  "auto/automationForm/LoadSecretChoices",
  { success: AutomationFormMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () =>
        client.listSecrets().pipe(
          Effect.match({
            onSuccess: (secrets) => AutomationFormMessage.SucceededLoadSecrets({ secrets }),
            onFailure: (error) =>
              AutomationFormMessage.FailedLoadSecrets({ reason: error.message }),
          }),
        );
    }),
  );
}

/** Creates the automation (`id` null), or replaces every field of an existing one. */
export class SaveAutomation extends Command.Service<SaveAutomation>()(
  "auto/automationForm/SaveAutomation",
  {
    args: { id: Schema.NullOr(AutomationId), input: AutomationInput },
    success: AutomationFormMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id, input }) =>
        (id === null ? client.createAutomation(input) : client.updateAutomation(id, input)).pipe(
          Effect.match({
            onSuccess: (automation) =>
              AutomationFormMessage.SucceededSaveAutomation({ automation }),
            onFailure: (error) =>
              AutomationFormMessage.FailedSaveAutomation({ reason: error.message }),
          }),
        );
    }),
  );
}
