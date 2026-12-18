/** The message of a thrown value (a Web API, driver or crypto error) for a typed error. */
export const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);
