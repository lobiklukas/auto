/**
 * User sign-in through the real routes and Better Auth, over a migrated SQLite
 * file. Stand-ins: the mailbox, and GitHub's endpoints (behind `fetch`).
 */
import { describe, expect, it } from "@effect/vitest";
import { getMigrations } from "better-auth/db/migration";
import { Effect, Schema } from "effect";
import { vi } from "vitest";
import type { EmailMessage } from "../../core/emails.ts";
import {
  CreatedInvitation,
  Invitation,
  Member,
  type Role,
  SignInMethods,
  Viewer,
} from "../../domain/Team.ts";
import { ErrorBody } from "../../http/respond.ts";
import { type Fetch, inProcessApi } from "../../http/testing.ts";
import { apiPaths } from "../../routes.ts";
import { migratedSqlite } from "../d1/testing.ts";
import { schemaOptions } from "./betterAuth.ts";
import { lastLink, signInServer } from "./testing.ts";

const ORIGIN = "https://auto.example.test";
const ADMIN = "admin-token";
const asAdmin = { authorization: `Bearer ${ADMIN}` };

type GitHubUser = { readonly email: string; readonly verified: boolean };

const server = (options: { readonly mailFails?: boolean } = {}) =>
  Effect.gen(function* () {
    const { layer, ...rest } = yield* signInServer({
      ...options,
      origin: ORIGIN,
      adminToken: ADMIN,
    });
    return { ...rest, fetch: yield* inProcessApi.pipe(Effect.provide(layer)) };
  });

let clientAddress = 0;

const call = (
  fetch: Fetch,
  method: string,
  path: string,
  options: { readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) =>
  Effect.promise(async () => {
    clientAddress += 1;
    const response = await fetch(new URL(path, ORIGIN), {
      method,
      headers: {
        origin: ORIGIN,
        // A new address each time, so the rate limits stay out of the way.
        "x-forwarded-for": `10.0.${clientAddress >> 8}.${clientAddress & 255}`,
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        ...options.headers,
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    return {
      status: response.status,
      location: response.headers.get("location"),
      cookie: response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0] ?? "")
        .join("; "),
      text: await response.text(),
    };
  });

const decode = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, text: string): S["Type"] =>
  Schema.decodeUnknownSync(Schema.fromJsonString(schema))(text);

const invite = (fetch: Fetch, email: string, role: Role, headers: Record<string, string>) =>
  call(fetch, "POST", apiPaths.invitations(), { headers, body: { email, role } });

const askForLink = (fetch: Fetch, email: string) =>
  call(fetch, "POST", apiPaths.authMagicLink(), {
    body: { email, callbackURL: "/runs", errorCallbackURL: "/" },
  });

/** Invites the address and signs it in by email; the headers of its session. */
const signedIn = Effect.fn(function* (
  { fetch, inbox }: { readonly fetch: Fetch; readonly inbox: ReadonlyArray<EmailMessage> },
  email: string,
  role: Role,
) {
  expect((yield* invite(fetch, email, role, asAdmin)).status).toBe(201);
  yield* askForLink(fetch, email);
  const opened = yield* call(fetch, "GET", lastLink(inbox));
  expect(opened).toMatchObject({ status: 302, location: `${ORIGIN}/runs` });
  return { cookie: opened.cookie };
});

const viewer = (fetch: Fetch, headers: Record<string, string>) =>
  Effect.map(call(fetch, "GET", apiPaths.session(), { headers }), ({ text }) =>
    decode(Viewer, text),
  );

const memberNamed = (fetch: Fetch, email: string) =>
  Effect.gen(function* () {
    const { text } = yield* call(fetch, "GET", apiPaths.members(), { headers: asAdmin });
    const member = decode(Schema.Array(Member), text).find((each) => each.email === email);
    if (member === undefined) return yield* Effect.die(new Error(`no member ${email}`));
    return member;
  });

/** Signs in through GitHub, which says it is `user`. */
const withGitHub = Effect.fn(function* (fetch: Fetch, user: GitHubUser) {
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      vi.stubGlobal("fetch", async (input: string | URL | Request) => {
        const { host, pathname } = new URL(input instanceof Request ? input.url : input);
        const answers: Record<string, unknown> = {
          "github.com/login/oauth/access_token": {
            access_token: "gho_1",
            token_type: "bearer",
            scope: "user:email",
          },
          "api.github.com/user": { id: 7, login: "ada", name: "Ada", email: user.email },
          "api.github.com/user/emails": [{ ...user, primary: true, visibility: null }],
        };
        const answer = answers[`${host}${pathname}`];
        return answer === undefined
          ? new Response("not found", { status: 404 })
          : Response.json(answer);
      }),
    ),
    () => Effect.sync(() => vi.unstubAllGlobals()),
  );
  const start = yield* call(fetch, "POST", apiPaths.authSocial(), {
    body: { provider: "github", callbackURL: "/", errorCallbackURL: "/", disableRedirect: true },
  });
  const url = new URL(decode(Schema.Struct({ url: Schema.String }), start.text).url);
  expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/github`);
  const state = url.searchParams.get("state") ?? "";
  return yield* call(fetch, "GET", `/api/auth/callback/github?code=c1&state=${state}`, {
    headers: { cookie: start.cookie },
  });
}, Effect.scoped);

describe("user sign-in", () => {
  it.effect("has the tables Better Auth expects", () =>
    Effect.gen(function* () {
      const { db } = yield* migratedSqlite;
      const migrations = yield* Effect.promise(() =>
        getMigrations({ ...schemaOptions, database: db }),
      );
      expect(migrations.toBeCreated).toEqual([]);
      expect(migrations.toBeAdded).toEqual([]);
      expect(migrations.toBeAddedIndexes).toEqual([]);
    }),
  );

  it.effect("signs an invited address up by email, once per link, with the invited role", () =>
    Effect.gen(function* () {
      const { fetch, inbox } = yield* server();
      expect(
        decode(SignInMethods, (yield* call(fetch, "GET", apiPaths.signIn())).text).methods,
      ).toEqual(["github", "email"]);

      const invited = yield* invite(fetch, " Ada@Example.com ", "admin", asAdmin);
      expect(decode(CreatedInvitation, invited.text)).toMatchObject({
        invitation: { email: "ada@example.com", role: "admin" },
        url: `${ORIGIN}/`,
        email: "sent",
      });
      expect(inbox).toHaveLength(1);
      expect(inbox[0]).toMatchObject({ to: "ada@example.com" });

      // The same answer for an address nobody invited, but no email.
      const known = yield* askForLink(fetch, "ada@example.com");
      expect(inbox).toHaveLength(2);
      const unknown = yield* askForLink(fetch, "eve@example.com");
      expect({ status: unknown.status, text: unknown.text }).toEqual({
        status: known.status,
        text: known.text,
      });
      expect(inbox).toHaveLength(2);

      const link = lastLink(inbox);
      const opened = yield* call(fetch, "GET", link);
      expect(opened).toMatchObject({ status: 302, location: `${ORIGIN}/runs` });
      expect(yield* viewer(fetch, { cookie: opened.cookie })).toMatchObject({
        kind: "user",
        member: { name: "ada@example.com", email: "ada@example.com", role: "admin" },
      });
      const pending = yield* call(fetch, "GET", apiPaths.invitations(), { headers: asAdmin });
      expect(decode(Schema.Array(Invitation), pending.text)).toEqual([]);

      const again = yield* call(fetch, "GET", link);
      expect(again.location).toContain("error=INVALID_TOKEN");
      expect(again.cookie).toBe("");
      const taken = yield* invite(fetch, "ada@example.com", "member", asAdmin);
      expect(taken.status).toBe(409);
      expect(decode(ErrorBody, taken.text).code).toBe("AlreadyMember");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a link whose invitation was revoked meanwhile", () =>
    Effect.gen(function* () {
      const { fetch, inbox } = yield* server();
      const invited = yield* invite(fetch, "ada@example.com", "member", asAdmin);
      const { invitation } = decode(CreatedInvitation, invited.text);
      yield* askForLink(fetch, "ada@example.com");
      yield* call(fetch, "DELETE", apiPaths.invitation(invitation.id), { headers: asAdmin });
      const opened = yield* call(fetch, "GET", lastLink(inbox));
      expect(opened.location).toContain("error=not_invited");
      expect(opened.cookie).toBe("");
    }).pipe(Effect.scoped),
  );

  it.effect("lets GitHub in only with a verified, invited address, linked to its user", () =>
    Effect.gen(function* () {
      const instance = yield* server();
      const { fetch, db } = instance;
      const users = () => db.prepare("SELECT email FROM auth_users ORDER BY email").all();

      const stranger = yield* withGitHub(fetch, { email: "eve@example.com", verified: true });
      expect(stranger.location).toContain("error=not_invited");
      yield* invite(fetch, "ada@example.com", "member", asAdmin);
      const unverified = yield* withGitHub(fetch, { email: "ada@example.com", verified: false });
      expect(unverified.location).toContain("error=email_not_verified");
      expect(users()).toEqual([]);

      const session = yield* signedIn(instance, "ada@example.com", "member");
      const unproven = yield* withGitHub(fetch, { email: "ada@example.com", verified: false });
      expect(unproven.location).toContain("error=account_not_linked");
      const linked = yield* withGitHub(fetch, { email: "ada@example.com", verified: true });
      expect(linked).toMatchObject({ status: 302, location: "/" });
      expect(yield* viewer(fetch, { cookie: linked.cookie })).toEqual(
        yield* viewer(fetch, session),
      );
      expect(users()).toHaveLength(1);
      const [account] = db.prepare("SELECT accessToken FROM auth_accounts").all();
      expect(account?.["accessToken"]).not.toContain("gho_1");
    }).pipe(Effect.scoped),
  );

  it.effect("limits who manages the team by role", () =>
    Effect.gen(function* () {
      const instance = yield* server();
      const { fetch } = instance;
      const owner = yield* signedIn(instance, "owner@example.com", "owner");
      const admin = yield* signedIn(instance, "admin@example.com", "admin");
      const member = yield* signedIn(instance, "member@example.com", "member");
      const [ownerId, adminId, memberId] = yield* Effect.forEach(
        ["owner@example.com", "admin@example.com", "member@example.com"],
        (email) => Effect.map(memberNamed(fetch, email), ({ id }) => apiPaths.member(id)),
      );
      if (ownerId === undefined || adminId === undefined || memberId === undefined) {
        return expect.unreachable();
      }
      const setRole = (headers: Record<string, string>, path: string, role: Role) =>
        Effect.map(call(fetch, "PATCH", path, { headers, body: { role } }), (r) => r.status);
      const remove = (headers: Record<string, string>, path: string) =>
        Effect.map(call(fetch, "DELETE", path, { headers }), (r) => r.status);
      const status = Effect.map((response: { readonly status: number }) => response.status);

      // Everyone uses the server; a member does not manage the team.
      expect(yield* status(call(fetch, "GET", apiPaths.runs(), { headers: member }))).toBe(200);
      expect(yield* status(invite(fetch, "x@example.com", "member", member))).toBe(403);
      expect(yield* setRole(member, memberId, "owner")).toBe(403);
      expect(yield* remove(member, adminId)).toBe(403);

      // An admin does, but not the owners.
      expect(yield* status(invite(fetch, "x@example.com", "owner", admin))).toBe(403);
      expect(yield* setRole(admin, memberId, "owner")).toBe(403);
      expect(yield* setRole(admin, ownerId, "member")).toBe(403);
      expect(yield* remove(admin, ownerId)).toBe(403);
      yield* invite(fetch, "boss@example.com", "owner", owner);
      expect(yield* status(invite(fetch, "boss@example.com", "member", admin))).toBe(403);
      expect(yield* setRole(admin, memberId, "admin")).toBe(200);

      // Nobody changes themselves, not through Better Auth's own route either.
      expect(yield* setRole(owner, ownerId, "member")).toBe(403);
      expect(yield* remove(owner, ownerId)).toBe(403);
      yield* call(fetch, "POST", "/api/auth/update-user", {
        headers: admin,
        body: { role: "owner" },
      });
      expect((yield* memberNamed(fetch, "admin@example.com")).role).toBe("admin");

      // A removed member is out at once.
      expect(yield* remove(owner, adminId)).toBe(200);
      expect(yield* status(call(fetch, "GET", apiPaths.runs(), { headers: admin }))).toBe(401);
      expect(yield* remove(owner, adminId)).toBe(404);
    }).pipe(Effect.scoped),
  );

  it.effect("ends the session on the server when logging out", () =>
    Effect.gen(function* () {
      const instance = yield* server();
      const { fetch } = instance;
      const session = yield* signedIn(instance, "ada@example.com", "member");
      const logout = yield* call(fetch, "DELETE", apiPaths.session(), { headers: session });
      expect(logout.status).toBe(200);
      expect(logout.cookie).toContain("session_token=;");
      expect((yield* call(fetch, "GET", apiPaths.runs(), { headers: session })).status).toBe(401);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps an invitation whose email failed, and says so", () =>
    Effect.gen(function* () {
      const { fetch } = yield* server({ mailFails: true });
      const invited = yield* invite(fetch, "ada@example.com", "member", asAdmin);
      expect(decode(CreatedInvitation, invited.text).email).toBe("failed");
      const github = yield* withGitHub(fetch, { email: "ada@example.com", verified: true });
      expect(yield* viewer(fetch, { cookie: github.cookie })).toMatchObject({
        member: { name: "Ada", role: "member" },
      });
    }).pipe(Effect.scoped),
  );
});
