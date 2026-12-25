/**
 * The self-hosted server's configuration, read at the edge: the portable
 * server settings plus where it listens and where the SQLite file lives.
 */
import { Config } from "effect";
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
});
export type SelfHostedConfig = Config.Success<typeof SelfHostedConfig>;
