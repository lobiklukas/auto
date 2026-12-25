/** The team page's messages and Model; the team itself is its query results. */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { InvitationId, UserId } from "../../../domain/Ids.ts";
import { CreatedInvitation, Member, Role } from "../../../domain/Team.ts";

export const TeamMessage = UiSchema.TaggedEnum({
  Invited: { created: CreatedInvitation },
  PickedRole: { member: Member, role: Role },
  ClickedRemove: { id: UserId },
  ClickedKeep: {},
  ConfirmedRemove: { member: Member },
  ClickedRevoke: { id: InvitationId, email: Schema.String },
  /** A change went through; `title` says which, in a toast. */
  SucceededChange: { key: Schema.String, title: Schema.String },
  FailedChange: { reason: Schema.String },
});
export type TeamMessage = typeof TeamMessage.Type;

export const TeamModel = Schema.Struct({
  /** The member whose Remove waits for a confirmation. */
  confirmingRemove: Schema.NullOr(UserId),
  error: Schema.NullOr(Schema.String),
  /** The last invitation made here, while its email did not go out: its link is passed on by hand. */
  unsent: Schema.NullOr(CreatedInvitation),
});
export type TeamModel = typeof TeamModel.Type;
