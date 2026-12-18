/**
 * The self-hosted server's configuration, read at the edge: the portable
 * server settings plus where it listens, where the SQLite file lives, and the
 * public URL it is reached at.
 */
import * as Config from "effect/Config";
import { ServerConfig } from "../serverConfig.ts";

const DEFAULT_PORT = 8080;

export const SelfHostedConfig = Config.all({
  server: ServerConfig,
  /**
   * The interface to listen on. Loopback by default, so a local server with no
   * tokens (an open API) is not reachable from the network; the image sets `0.0.0.0`.
   */
  host: Config.String("HOST").pipe(Config.withDefault("127.0.0.1")),
  port: Config.Port("PORT").pipe(Config.withDefault(DEFAULT_PORT)),
  dbPath: Config.String("AUTO_DB_PATH").pipe(Config.withDefault("data/auto.db")),
  /**
   * The origin users and hooks reach (e.g. `https://auto.example.com` behind a
   * TLS proxy). Requests are seen at this origin, so the session cookie is
   * `Secure` behind HTTPS; unset, the connection's own scheme and host apply.
   * Only the scheme and host are used: a path is ignored.
   */
  publicUrl: Config.option(Config.URL("AUTO_PUBLIC_URL")),
});
export type SelfHostedConfig = Config.Success<typeof SelfHostedConfig>;
