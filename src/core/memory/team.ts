import { Effect, Layer, Ref } from "effect";
import type { Invitation, Member } from "../../domain/Team.ts";
import { TeamStore } from "../stores.ts";

const newestFirst = (a: Invitation, b: Invitation) => b.id.localeCompare(a.id);

/** In-memory TeamStore for tests, with `members` signed up already (Ref operations cannot fail). */
export const memoryTeamStore = (members: ReadonlyArray<Member> = []): Layer.Layer<TeamStore> =>
  Layer.effect(
    TeamStore,
    Effect.gen(function* () {
      const users = yield* Ref.make(members);
      const invitations = yield* Ref.make<ReadonlyArray<Invitation>>([]);
      return TeamStore.of({
        listMembers: () =>
          Ref.get(users).pipe(
            Effect.map((all) => [...all].sort((a, b) => a.name.localeCompare(b.name))),
          ),
        getMember: (id) =>
          Ref.get(users).pipe(Effect.map((all) => all.find((member) => member.id === id))),
        findMember: (email) =>
          Ref.get(users).pipe(Effect.map((all) => all.find((member) => member.email === email))),
        setRole: (id, role) =>
          Ref.update(users, (all) =>
            all.map((member) => (member.id === id ? { ...member, role } : member)),
          ),
        removeMember: (id) => Ref.update(users, (all) => all.filter((member) => member.id !== id)),
        listInvitations: (now) =>
          Ref.get(invitations).pipe(
            Effect.map((all) =>
              all.filter((invitation) => invitation.expiresAt > now).sort(newestFirst),
            ),
          ),
        getInvitation: (id) =>
          Ref.get(invitations).pipe(
            Effect.map((all) => all.find((invitation) => invitation.id === id)),
          ),
        findInvitation: (email, now) =>
          Ref.get(invitations).pipe(
            Effect.map((all) =>
              all.find((invitation) => invitation.email === email && invitation.expiresAt > now),
            ),
          ),
        putInvitation: (invitation) =>
          Ref.update(invitations, (all) => [
            ...all.filter((other) => other.email !== invitation.email),
            invitation,
          ]),
        removeInvitation: (id) =>
          Ref.update(invitations, (all) => all.filter((invitation) => invitation.id !== id)),
      });
    }),
  );
