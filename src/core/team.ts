/**
 * The team: who may invite, change and remove whom, and which addresses may
 * sign up. The sign-in library adds the users; it asks `admit` first.
 */
import { Context, Effect, Layer, Option } from "effect";
import type { InvitationId, UserId } from "../domain/Ids.ts";
import {
  AlreadyMember,
  type CreatedInvitation,
  type EmailOutcome,
  Forbidden,
  type Invitation,
  type InvitationInput,
  InvitationNotFound,
  mayManage,
  type Member,
  MemberNotFound,
  type Role,
  type TeamStorageError,
  type Viewer,
  viewerRole,
} from "../domain/Team.ts";
import { invitationEmail } from "./emails.ts";
import { mintInvitationId } from "./ids.ts";
import { Mailer } from "./mailer.ts";
import { TeamStore } from "./stores.ts";
import { isoAfter, nowIso } from "./time.ts";

const INVITATION_MS = 7 * 24 * 60 * 60 * 1000;

export type TeamShape = {
  readonly members: () => Effect.Effect<ReadonlyArray<Member>, TeamStorageError>;
  readonly setRole: (
    viewer: Viewer,
    id: UserId,
    role: Role,
  ) => Effect.Effect<Member, MemberNotFound | Forbidden | TeamStorageError>;
  readonly removeMember: (
    viewer: Viewer,
    id: UserId,
  ) => Effect.Effect<void, MemberNotFound | Forbidden | TeamStorageError>;
  readonly invitations: () => Effect.Effect<ReadonlyArray<Invitation>, TeamStorageError>;
  /** Invites and emails the address; `url` is where the invited person signs in. */
  readonly invite: (
    viewer: Viewer,
    input: InvitationInput,
    url: string,
  ) => Effect.Effect<CreatedInvitation, AlreadyMember | Forbidden | TeamStorageError>;
  readonly revoke: (
    viewer: Viewer,
    id: InvitationId,
  ) => Effect.Effect<void, InvitationNotFound | Forbidden | TeamStorageError>;
  /** The invitation that lets this address sign up now, if any. */
  readonly admit: (email: string) => Effect.Effect<Option.Option<Invitation>, TeamStorageError>;
  /** Whether the address could sign in: a member's, or an invited one. */
  readonly knows: (email: string) => Effect.Effect<boolean, TeamStorageError>;
  /** The invited person signed up, so the invitation is used up. */
  readonly settle: (email: string) => Effect.Effect<void, TeamStorageError>;
};

export class Team extends Context.Service<Team, TeamShape>()("auto/Team") {}

const inviterName = (viewer: Viewer): string =>
  viewer.kind === "user" ? viewer.member.name : "The administrator";

const make = Effect.gen(function* () {
  const store = yield* TeamStore;
  const mailer = yield* Mailer;

  const requireManager = (viewer: Viewer, role: Role): Effect.Effect<void, Forbidden> =>
    mayManage(viewerRole(viewer), role)
      ? Effect.void
      : Effect.fail(
          new Forbidden({
            message:
              viewerRole(viewer) === "admin"
                ? "only an owner can manage owners"
                : "only an owner or admin can manage the team",
          }),
        );

  /** The member, once `viewer` may manage them; never the viewer, so an owner always remains. */
  const manageable = Effect.fn("Team.manageable")(function* (viewer: Viewer, id: UserId) {
    yield* requireManager(viewer, "member");
    const member = yield* store.getMember(id);
    if (member === undefined) return yield* new MemberNotFound({ id });
    if (viewer.kind === "user" && viewer.member.id === id) {
      return yield* new Forbidden({ message: "you cannot change or remove yourself" });
    }
    yield* requireManager(viewer, member.role);
    return member;
  });

  const setRole = Effect.fn("Team.setRole")(function* (viewer: Viewer, id: UserId, role: Role) {
    const member = yield* manageable(viewer, id);
    yield* requireManager(viewer, role);
    yield* store.setRole(id, role);
    return { ...member, role };
  });

  const removeMember = Effect.fn("Team.removeMember")(function* (viewer: Viewer, id: UserId) {
    yield* manageable(viewer, id);
    yield* store.removeMember(id);
  });

  const sendInvitation = (invitation: Invitation, url: string): Effect.Effect<EmailOutcome> =>
    mailer.enabled
      ? mailer.send(invitationEmail(invitation, url)).pipe(
          Effect.as<EmailOutcome>("sent"),
          Effect.catch((error) =>
            Effect.logWarning(`invitation ${invitation.id}: ${error.message}`).pipe(
              Effect.as<EmailOutcome>("failed"),
            ),
          ),
        )
      : Effect.succeed("off");

  const invite = Effect.fn("Team.invite")(function* (
    viewer: Viewer,
    { email, role }: InvitationInput,
    url: string,
  ) {
    yield* requireManager(viewer, role);
    if ((yield* store.findMember(email)) !== undefined) return yield* new AlreadyMember({ email });
    // Inviting again replaces the invitation, so an admin must not lower an owner's this way.
    const current = yield* store.findInvitation(email, yield* nowIso);
    if (current !== undefined) yield* requireManager(viewer, current.role);
    const invitation: Invitation = {
      id: yield* mintInvitationId,
      email,
      role,
      invitedBy: inviterName(viewer),
      createdAt: yield* nowIso,
      expiresAt: yield* isoAfter(INVITATION_MS),
    };
    yield* store.putInvitation(invitation);
    return { invitation, url, email: yield* sendInvitation(invitation, url) };
  });

  const revoke = Effect.fn("Team.revoke")(function* (viewer: Viewer, id: InvitationId) {
    yield* requireManager(viewer, "member");
    const invitation = yield* store.getInvitation(id);
    if (invitation === undefined) return yield* new InvitationNotFound({ id });
    yield* requireManager(viewer, invitation.role);
    yield* store.removeInvitation(id);
  });

  const pending = Effect.fn("Team.pending")(function* (email: string) {
    return yield* store.findInvitation(email.toLowerCase(), yield* nowIso);
  });

  return Team.of({
    members: () => store.listMembers(),
    setRole,
    removeMember,
    invitations: () => Effect.flatMap(nowIso, store.listInvitations),
    invite,
    revoke,
    admit: (email) => pending(email).pipe(Effect.map(Option.fromUndefinedOr)),
    knows: Effect.fn("Team.knows")(function* (email: string) {
      if ((yield* store.findMember(email.toLowerCase())) !== undefined) return true;
      return (yield* pending(email)) !== undefined;
    }),
    settle: Effect.fn("Team.settle")(function* (email: string) {
      const invitation = yield* pending(email);
      if (invitation !== undefined) yield* store.removeInvitation(invitation.id);
    }),
  });
});

export const TeamLive = Layer.effect(Team, make);
