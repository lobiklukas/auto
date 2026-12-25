/** Test support: the services with real user sign-in over a migrated SQLite file, and its mailbox. */
import { NodeSqliteDialect } from "@better-auth/kysely-adapter/node-sqlite-dialect";
import { Effect, Layer, Option, Redacted } from "effect";
import { coreLive } from "../../core/app.ts";
import type { EmailMessage } from "../../core/emails.ts";
import { Mailer, MailerError } from "../../core/mailer.ts";
import { memoryInfrastructure } from "../../core/memory/index.ts";
import { ApiAuth, makeApiAuth } from "../../http/auth.ts";
import { d1Stores } from "../d1/index.ts";
import { migratedSqlite } from "../d1/testing.ts";
import { signInLayer } from "./betterAuth.ts";

/** GitHub and email sign-in at `origin`; `inbox` collects the emails. */
export const signInServer = Effect.fn("signInServer")(function* (options: {
  readonly origin: string;
  readonly adminToken: string;
  readonly mailFails?: boolean;
  readonly inbox?: Array<EmailMessage>;
}) {
  const { db, client } = yield* migratedSqlite;
  const inbox = options.inbox ?? [];
  const mailer = Layer.succeed(
    Mailer,
    Mailer.of({
      enabled: true,
      send: (message) =>
        options.mailFails === true
          ? Effect.fail(new MailerError({ message: "Resend answered 500" }))
          : Effect.sync(() => void inbox.push(message)),
    }),
  );
  const layer = signInLayer(
    Option.some({
      secret: Redacted.make("a-test-secret-of-at-least-32-characters"),
      publicUrl: new URL(options.origin),
      google: Option.none(),
      github: Option.some({ clientId: "app", clientSecret: Redacted.make("shh") }),
    }),
    {
      database: {
        dialect: new NodeSqliteDialect({ database: db }),
        type: "sqlite",
        transaction: false,
      },
      ipHeader: "x-forwarded-for",
    },
  ).pipe(
    Layer.provideMerge(coreLive),
    // The SQLite stores take the place of the memory ones.
    Layer.provideMerge(Layer.merge(memoryInfrastructure({ mailer }), d1Stores(client))),
    Layer.provideMerge(
      Layer.effect(
        ApiAuth,
        makeApiAuth({
          adminToken: Option.some(Redacted.make(options.adminToken)),
          executorToken: Option.none(),
        }),
      ),
    ),
  );
  return { db, inbox, layer };
});

/** The link in the last email. */
export const lastLink = (inbox: ReadonlyArray<EmailMessage>): string => {
  const link = /https?:\S+/.exec(inbox.at(-1)?.text ?? "")?.[0];
  if (link === undefined) throw new Error("no email with a link");
  return link;
};
