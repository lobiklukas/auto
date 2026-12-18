/** The secrets page's own write, answered with a `SecretsMessage`; its forms run theirs. */
import { Effect } from "effect";
import { Command } from "effect/ui";
import { AutoClient } from "../../../client/AutoClient.ts";
import { SecretId } from "../../../domain/Ids.ts";
import { SecretName } from "../../../domain/Secret.ts";
import { AutomationsTag } from "../../automations/ListAutomations.ts";
import { SecretsTag } from "../../secrets/ListSecrets.ts";
import { SecretsMessage } from "./SecretsModel.ts";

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
