/**
 * The team of this server: its members, the invitations that let new ones sign
 * up, and who makes a request. One server is one team, so a role is a field of
 * the user rather than of a membership.
 */
import { Schema, SchemaTransformation } from "effect";
import { InvitationId, Timestamp, UserId } from "./Ids.ts";

export const Role = Schema.Literals(["owner", "admin", "member"]);
export type Role = typeof Role.Type;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_CHARS = 254;

/** Trimmed and lowercase, so one address has one spelling. */
export const EmailAddress = Schema.String.pipe(
  Schema.decodeTo(
    Schema.String.pipe(
      Schema.check(
        Schema.isPattern(EMAIL_PATTERN, { message: "not an email address" }),
        Schema.isMaxLength(MAX_EMAIL_CHARS),
      ),
    ),
    SchemaTransformation.transform({
      decode: (text) => text.trim().toLowerCase(),
      encode: (email) => email,
    }),
  ),
);
export type EmailAddress = typeof EmailAddress.Type;

export const Member = Schema.Struct({
  id: UserId,
  /** The provider's name for them; their address when it has none. */
  name: Schema.String,
  email: EmailAddress,
  role: Role,
  createdAt: Timestamp,
});
export type Member = typeof Member.Type;

export const MemberUpdate = Schema.Struct({ role: Role });
export type MemberUpdate = typeof MemberUpdate.Type;

/** Lets the owner of `email` sign up, with `role`, until `expiresAt`. */
export const Invitation = Schema.Struct({
  id: InvitationId,
  email: EmailAddress,
  role: Role,
  /** The inviter's name as it was then. */
  invitedBy: Schema.String,
  createdAt: Timestamp,
  expiresAt: Timestamp,
});
export type Invitation = typeof Invitation.Type;

export const InvitationInput = Schema.Struct({ email: EmailAddress, role: Role });
export type InvitationInput = typeof InvitationInput.Type;

/** What became of an invitation's email; `off` when the server sends none. */
export const EmailOutcome = Schema.Literals(["sent", "failed", "off"]);
export type EmailOutcome = typeof EmailOutcome.Type;

export const CreatedInvitation = Schema.Struct({
  invitation: Invitation,
  /** Where the invited person signs in: the server itself, so it is no secret. */
  url: Schema.String,
  email: EmailOutcome,
});
export type CreatedInvitation = typeof CreatedInvitation.Type;

/** Who makes a request: a signed-in member, the admin token, or anyone on a server without one. */
export const Viewer = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user"), member: Member }),
  Schema.Struct({ kind: Schema.Literal("token") }),
  Schema.Struct({ kind: Schema.Literal("open") }),
]);
export type Viewer = typeof Viewer.Type;

/** The admin token and an open server act as an owner. */
export const viewerRole = (viewer: Viewer): Role =>
  viewer.kind === "user" ? viewer.member.role : "owner";

/** Whether `actor` may give, change or take away `role`: admins manage the team, but only owners the owners. */
export const mayManage = (actor: Role, role: Role): boolean =>
  actor === "owner" || (actor === "admin" && role !== "owner");

export const SocialProvider = Schema.Literals(["google", "github"]);
export type SocialProvider = typeof SocialProvider.Type;

export const SignInMethod = Schema.Literals(["google", "github", "email"]);
export type SignInMethod = typeof SignInMethod.Type;

export const SignInMethods = Schema.Struct({ methods: Schema.Array(SignInMethod) });
export type SignInMethods = typeof SignInMethods.Type;

export class MemberNotFound extends Schema.TaggedError<MemberNotFound>()("MemberNotFound", {
  id: Schema.String,
}) {}

export class InvitationNotFound extends Schema.TaggedError<InvitationNotFound>()(
  "InvitationNotFound",
  { id: Schema.String },
) {}

export class AlreadyMember extends Schema.TaggedError<AlreadyMember>()("AlreadyMember", {
  email: Schema.String,
}) {}

/** The caller is known, but its role does not allow this. */
export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {
  message: Schema.String,
}) {}

export class TeamStorageError extends Schema.TaggedError<TeamStorageError>()("TeamStorageError", {
  message: Schema.String,
}) {}
