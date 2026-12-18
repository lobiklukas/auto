/** The secrets page's Commands, each answered with a `SecretsMessage`. */
import { Effect } from "effect";
import { Command } from "effect/ui";
import { AutoClient } from "../../../client/AutoClient.ts";
import { SecretId } from "../../../domain/Ids.ts";
import { SecretInput, SecretUpdate } from "../../../domain/Secret.ts";
import { SecretsMessage } from "./SecretsModel.ts";

export class LoadSecrets extends Command.Service<LoadSecrets>()("auto/secrets/LoadSecrets", {
  success: SecretsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () =>
        client.listSecrets().pipe(
          Effect.match({
            onSuccess: (secrets) => SecretsMessage.SucceededLoadSecrets({ secrets }),
            onFailure: (error) => SecretsMessage.FailedLoadSecrets({ reason: error.message }),
          }),
        );
    }),
  );
}

/** The automations, to name the ones each secret is used by. */
export class LoadSecretUsers extends Command.Service<LoadSecretUsers>()(
  "auto/secrets/LoadSecretUsers",
  { success: SecretsMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () =>
        client.listAutomations().pipe(
          Effect.match({
            onSuccess: (automations) => SecretsMessage.SucceededLoadAutomations({ automations }),
            onFailure: (error) => SecretsMessage.FailedLoadAutomations({ reason: error.message }),
          }),
        );
    }),
  );
}

export class CreateSecret extends Command.Service<CreateSecret>()("auto/secrets/CreateSecret", {
  args: { input: SecretInput },
  success: SecretsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ input }) =>
        client.createSecret(input).pipe(
          Effect.match({
            onSuccess: (secret) => SecretsMessage.SucceededCreateSecret({ secret }),
            onFailure: (error) => SecretsMessage.FailedCreateSecret({ reason: error.message }),
          }),
        );
    }),
  );
}

/** Rotates the value and/or changes the description. */
export class UpdateSecret extends Command.Service<UpdateSecret>()("auto/secrets/UpdateSecret", {
  args: { id: SecretId, update: SecretUpdate },
  success: SecretsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id, update }) =>
        client.updateSecret(id, update).pipe(
          Effect.match({
            onSuccess: (secret) => SecretsMessage.SucceededUpdateSecret({ secret }),
            onFailure: (error) => SecretsMessage.FailedUpdateSecret({ reason: error.message }),
          }),
        );
    }),
  );
}

export class DeleteSecret extends Command.Service<DeleteSecret>()("auto/secrets/DeleteSecret", {
  args: { id: SecretId },
  success: SecretsMessage,
  group: ["id"],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id }) =>
        client.deleteSecret(id).pipe(
          Effect.match({
            onSuccess: () => SecretsMessage.SucceededDeleteSecret({ id }),
            onFailure: (error) =>
              SecretsMessage.FailedDeleteSecret({
                id,
                reason: error.message,
                inUse: error.code === "SecretInUse",
              }),
          }),
        );
    }),
  );
}
