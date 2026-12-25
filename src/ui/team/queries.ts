/** The team, who this browser is signed in as, and the ways to sign in. */
import { Effect, Schema } from "effect";
import { Query } from "effect/ui";
import { AutoClient, AutoClientError } from "../../client/AutoClient.ts";
import { Invitation, Member, SignInMethods, Viewer } from "../../domain/Team.ts";

/** The members, the invitations and the viewer: a change to one often changes another. */
export const TeamTag = Query.Tag("team");

export class ListMembers extends Query.Service<ListMembers>()("auto/ListMembers", {
  success: Schema.Array(Member),
  error: AutoClientError,
  staleTime: 0,
  tags: [TeamTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () => client.listMembers();
    }),
  );
}

export class ListInvitations extends Query.Service<ListInvitations>()("auto/ListInvitations", {
  success: Schema.Array(Invitation),
  error: AutoClientError,
  staleTime: 0,
  tags: [TeamTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () => client.listInvitations();
    }),
  );
}

export class GetViewer extends Query.Service<GetViewer>()("auto/GetViewer", {
  success: Viewer,
  error: AutoClientError,
  staleTime: 0,
  tags: [TeamTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () => client.viewer();
    }),
  );
}

export class GetSignInMethods extends Query.Service<GetSignInMethods>()("auto/GetSignInMethods", {
  success: SignInMethods,
  error: AutoClientError,
  // The server's configuration: it changes with a restart only.
  staleTime: "5 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return () => client.signInMethods();
    }),
  );
}
