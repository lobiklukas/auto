/** The team page's writes, each answered with a `TeamMessage`. */
import { Effect } from "effect";
import { Command } from "effect/ui";
import { AutoClient, type AutoClientError } from "../../../client/AutoClient.ts";
import { InvitationId } from "../../../domain/Ids.ts";
import { EmailAddress, Member, Role } from "../../../domain/Team.ts";
import { TeamTag } from "../../team/queries.ts";
import { TeamMessage } from "./TeamModel.ts";

const settled = <A>(
  change: Effect.Effect<A, AutoClientError>,
  done: { readonly key: string; readonly title: string },
) =>
  change.pipe(
    Effect.match({
      onSuccess: () => TeamMessage.SucceededChange(done),
      onFailure: (error) => TeamMessage.FailedChange({ reason: error.message }),
    }),
  );

export class SetMemberRole extends Command.Service<SetMemberRole>()("auto/team/SetMemberRole", {
  args: { member: Member, role: Role },
  success: TeamMessage,
  invalidates: () => [TeamTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ member, role }) =>
        settled(client.setMemberRole(member.id, role), {
          key: member.id,
          title: `${member.name} is now ${role === "member" ? "a member" : `an ${role}`}`,
        });
    }),
  );
}

export class RemoveMember extends Command.Service<RemoveMember>()("auto/team/RemoveMember", {
  args: { member: Member },
  success: TeamMessage,
  invalidates: () => [TeamTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ member }) =>
        settled(client.removeMember(member.id), {
          key: member.id,
          title: `Removed ${member.name}`,
        });
    }),
  );
}

export class RevokeInvitation extends Command.Service<RevokeInvitation>()(
  "auto/team/RevokeInvitation",
  {
    args: { id: InvitationId, email: EmailAddress },
    success: TeamMessage,
    invalidates: () => [TeamTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ id, email }) =>
        settled(client.revokeInvitation(id), {
          key: id,
          title: `Revoked the invitation of ${email}`,
        });
    }),
  );
}
