/**
 * The team over Better Auth's `auth_users` (its camelCase columns; it inserts
 * the rows) and our `invitations`.
 */
import { Effect } from "effect";
import { TeamStore, type TeamStoreShape } from "../../core/stores.ts";
import { Invitation, Member, TeamStorageError } from "../../domain/Team.ts";
import { type D1Client, d1Query } from "./query.ts";

const MEMBER = "SELECT id, name, email, role, createdAt FROM auth_users";
const INVITATION =
  "SELECT id, email, role, invited_by AS invitedBy, created_at AS createdAt, expires_at AS expiresAt FROM invitations";

export const makeD1TeamStore = (raw: D1Client): TeamStoreShape => {
  const query = d1Query(raw, (message) => new TeamStorageError({ message }));
  const member = Effect.fn("D1TeamStore.member")(function* (where: string, value: string) {
    const row = yield* query.first(raw.prepare(`${MEMBER} WHERE ${where} = ?`).bind(value));
    return row === null ? undefined : yield* query.decode(Member, row);
  });
  const invitation = (row: unknown) =>
    row === null ? Effect.succeed(undefined) : query.decode(Invitation, row);

  return TeamStore.of({
    listMembers: Effect.fn("D1TeamStore.listMembers")(function* () {
      const rows = yield* query.all(raw.prepare(`${MEMBER} ORDER BY name COLLATE NOCASE, id`));
      return yield* query.decodeAll(Member, rows);
    }),
    getMember: (id) => member("id", id),
    findMember: (email) => member("email", email),
    setRole: Effect.fn("D1TeamStore.setRole")(function* (id, role) {
      yield* query.run(raw.prepare("UPDATE auth_users SET role = ? WHERE id = ?").bind(role, id));
    }),
    // The sessions and accounts go with the user (ON DELETE CASCADE).
    removeMember: Effect.fn("D1TeamStore.removeMember")(function* (id) {
      yield* query.run(raw.prepare("DELETE FROM auth_users WHERE id = ?").bind(id));
    }),
    listInvitations: Effect.fn("D1TeamStore.listInvitations")(function* (now) {
      const rows = yield* query.all(
        raw.prepare(`${INVITATION} WHERE expires_at > ? ORDER BY id DESC`).bind(now),
      );
      return yield* query.decodeAll(Invitation, rows);
    }),
    getInvitation: Effect.fn("D1TeamStore.getInvitation")(function* (id) {
      return yield* invitation(
        yield* query.first(raw.prepare(`${INVITATION} WHERE id = ?`).bind(id)),
      );
    }),
    findInvitation: Effect.fn("D1TeamStore.findInvitation")(function* (email, now) {
      return yield* invitation(
        yield* query.first(
          raw.prepare(`${INVITATION} WHERE email = ? AND expires_at > ?`).bind(email, now),
        ),
      );
    }),
    putInvitation: Effect.fn("D1TeamStore.putInvitation")(function* (invited) {
      yield* query.run(
        raw
          .prepare(
            "INSERT INTO invitations (id, email, role, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (email) DO UPDATE SET id = excluded.id, role = excluded.role, invited_by = excluded.invited_by, created_at = excluded.created_at, expires_at = excluded.expires_at",
          )
          .bind(
            invited.id,
            invited.email,
            invited.role,
            invited.invitedBy,
            invited.createdAt,
            invited.expiresAt,
          ),
      );
    }),
    removeInvitation: Effect.fn("D1TeamStore.removeInvitation")(function* (id) {
      yield* query.run(raw.prepare("DELETE FROM invitations WHERE id = ?").bind(id));
    }),
  });
};
