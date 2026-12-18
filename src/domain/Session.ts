/** The UI's sign-in: the admin token, a string on the wire, exchanged for the session cookie. */
import { Schema } from "effect";

export const SessionLogin = Schema.Struct({ token: Schema.RedactedFromValue(Schema.String) });
export type SessionLogin = typeof SessionLogin.Type;
