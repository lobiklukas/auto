/**
 * The self-hosted server process (`mise run serve`, the `server` service of
 * `deploy/vm/compose.yml`). Reads its config from the environment and serves
 * until SIGINT/SIGTERM, then stops taking requests, lets in-flight ones and
 * background work finish, and closes the database.
 */
import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { fileURLToPath } from "node:url";
import { SelfHostedConfig } from "./config.ts";
import { selfHostedServer } from "./server.ts";

const UI_ROOT = fileURLToPath(new URL("../../../dist/", import.meta.url));

/** How long a stopping server lets in-flight requests finish, before background work drains. */
const REQUEST_DRAIN = "20 seconds";

const server = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* SelfHostedConfig;
    return selfHostedServer({ config, uiRoot: UI_ROOT }).pipe(
      Layer.provide(
        BunHttpServer.layer({
          hostname: config.host,
          port: config.port,
          gracefulShutdownTimeout: REQUEST_DRAIN,
        }),
      ),
    );
  }),
);

BunRuntime.runMain(Layer.launch(server));
