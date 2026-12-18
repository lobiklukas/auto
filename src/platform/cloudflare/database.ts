import * as Cloudflare from "@alchemy.run/cloudflare";

/** The D1 database holding every store; migrations apply on deploy and in dev. */
export const Database = Cloudflare.D1.Database("Database", {
  migrations: "./migrations",
});
