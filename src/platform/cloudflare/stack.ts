/**
 * The Alchemy stack: D1 for state, a `Command.Dev` Bun executor for local
 * development, the API Worker, and the Effect UI Website.
 */
import * as Command from "alchemy/Command";
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { EXECUTOR_PORT } from "../../constants.ts";
import { WORKER_FIRST_PATTERNS } from "../../routes.ts";
import Api from "./api.ts";
import { Database } from "./database.ts";

/** The local Bun executor process, started beside `alchemy dev` (a no-op on deploy). */
export const Executor = Command.Dev("Executor", {
  command: "bun run src/executor/server.ts",
  port: EXECUTOR_PORT,
});

/** The Effect UI site; `/api/*` and `/hooks/*` reach the API Worker through `edge.ts`. */
export const Web = Cloudflare.Website.EffectUI("Web", {
  main: "src/platform/cloudflare/edge.ts",
  env: { API: Api },
  assets: {
    runWorkerFirst: [...WORKER_FIRST_PATTERNS],
    notFoundHandling: "single-page-application",
  },
  dev: { host: "127.0.0.1", port: 5173, strictPort: true },
});

export { Api, Database };

export default Alchemy.Stack(
  "Auto",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Command.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    yield* Database;
    yield* Executor;
    yield* Api;
    const web = yield* Web;
    return { url: web.url };
  }),
);
