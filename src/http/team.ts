/** Team routes: the members, and the invitations that let new ones sign up. */
import { Effect, Layer, Option, Schema } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { Team } from "../core/team.ts";
import { InvitationId, UserId } from "../domain/Ids.ts";
import {
  CreatedInvitation,
  Forbidden,
  Invitation,
  InvitationInput,
  Member,
  MemberUpdate,
} from "../domain/Team.ts";
import { PATTERNS } from "../routes.ts";
import { CurrentViewer, userRoute } from "./auth.ts";
import { json, ok } from "./respond.ts";
import { SignIn } from "./signIn.ts";

const MemberPath = Schema.Struct({ id: UserId });
const InvitationPath = Schema.Struct({ id: InvitationId });
const MemberList = Schema.Array(Member);
const InvitationList = Schema.Array(Invitation);

const listMembers = userRoute(
  "GET",
  PATTERNS.members,
  Effect.gen(function* () {
    const team = yield* Team;
    return yield* json(MemberList, yield* team.members());
  }),
);

const updateMember = userRoute(
  "PATCH",
  PATTERNS.member,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(MemberPath);
    const { body } = yield* HttpRouter.schemaJson(Schema.Struct({ body: MemberUpdate }));
    const team = yield* Team;
    return yield* json(Member, yield* team.setRole(yield* CurrentViewer, id, body.role));
  }),
);

const removeMember = userRoute(
  "DELETE",
  PATTERNS.member,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(MemberPath);
    const team = yield* Team;
    yield* team.removeMember(yield* CurrentViewer, id);
    return yield* ok;
  }),
);

const listInvitations = userRoute(
  "GET",
  PATTERNS.invitations,
  Effect.gen(function* () {
    const team = yield* Team;
    return yield* json(InvitationList, yield* team.invitations());
  }),
);

const invite = userRoute(
  "POST",
  PATTERNS.invitations,
  Effect.gen(function* () {
    const { body } = yield* HttpRouter.schemaJson(Schema.Struct({ body: InvitationInput }));
    const { url } = yield* SignIn;
    if (Option.isNone(url)) {
      return yield* new Forbidden({ message: "user sign-in is off on this server" });
    }
    const team = yield* Team;
    const created = yield* team.invite(yield* CurrentViewer, body, url.value);
    return yield* json(CreatedInvitation, created, 201);
  }),
);

const revoke = userRoute(
  "DELETE",
  PATTERNS.invitation,
  Effect.gen(function* () {
    const { id } = yield* HttpRouter.schemaPathParams(InvitationPath);
    const team = yield* Team;
    yield* team.revoke(yield* CurrentViewer, id);
    return yield* ok;
  }),
);

export const teamRoutes = Layer.mergeAll(
  listMembers,
  updateMember,
  removeMember,
  listInvitations,
  invite,
  revoke,
);
