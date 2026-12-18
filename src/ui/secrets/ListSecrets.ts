/** Every shared secret (names and descriptions; values never leave the server). */
import { Effect, Schema } from "effect";
import { Query } from "effect/ui";
import { AutoClient, AutoClientError } from "../../client/AutoClient.ts";
import { Secret } from "../../domain/Secret.ts";

export const SecretsTag = Query.Tag("secrets");

export class ListSecrets extends Query.Service<ListSecrets>()("auto/ListSecrets", {
  success: Schema.Array(Secret),
  error: AutoClientError,
  staleTime: 0,
  tags: [SecretsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () => client.listSecrets();
    }),
  );
}
