/**
 * The server-facing commands get `AutoClient` from context, built for the
 * selected profile when the command runs.
 */
import { Effect } from "effect";
import { Command } from "effect/cli";
import { AutoClient, makeAutoClient } from "../client/AutoClient.ts";
import { resolveConnection } from "./profiles.ts";

const profileClient = resolveConnection.pipe(
  Effect.flatMap((connection) =>
    makeAutoClient({ baseUrl: connection.url, token: connection.token }),
  ),
);

/**
 * Provides `command`'s handler with the client of the selected profile. It goes
 * on each leaf command, not on a group: a group's own handler (its help) must
 * not need a server.
 */
export const withAutoClient = <Name extends string, Input, ContextInput, E, R>(
  command: Command.Command<Name, Input, ContextInput, E, R>,
) => Command.provideEffect(command, AutoClient, profileClient);
