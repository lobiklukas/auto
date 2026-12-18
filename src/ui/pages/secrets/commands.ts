/** The secrets page's writes, each answered with a `SecretsMessage`; each makes the secrets list stale. */
import { Effect } from "effect";
import { Command } from "effect/ui";
import { AutoClient } from "../../../client/AutoClient.ts";
import { SecretId } from "../../../domain/Ids.ts";
import { SecretInput, SecretName, SecretUpdate } from "../../../domain/Secret.ts";
import { AutomationsTag } from "../../automations/ListAutomations.ts";
import { SecretsTag } from "../../secrets/ListSecrets.ts";
import { SecretsMessage } from "./SecretsModel.ts";

export class CreateSecret extends Command.Service<CreateSecret>()("auto/secrets/CreateSecret", {
  args: { input: SecretInput },
  success: SecretsMessage,
  invalidates: () => [SecretsTag],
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
  invalidates: () => [SecretsTag],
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

/** A 409 means its users changed since the lists were read, so they are read again either way. */
export class DeleteSecret extends Command.Service<DeleteSecret>()("auto/secrets/DeleteSecret", {
  args: { id: SecretId, name: SecretName },
  success: SecretsMessage,
  group: ["id"],
  invalidates: () => [SecretsTag, AutomationsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id, name }) =>
        client.deleteSecret(id).pipe(
          Effect.match({
            onSuccess: () => SecretsMessage.SucceededDeleteSecret({ name }),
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
