/**
 * The Alchemy stack: D1 for state, the API Worker, the Effect UI Website, and
 * (under `alchemy dev` only) a `Command.Dev` executor worker that pulls runs
 * from the Website URL.
 */
import * as Command from "alchemy/Command";
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { WORKER_FIRST_PATTERNS } from "../../routes.ts";
import Api from "./api.ts";
import { Database } from "./database.ts";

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
    yield* Api;
    const web = yield* Web;
    // A no-op on deploy: a deployed server needs executors of its own.
    yield* Command.Dev("Executor", {
      command: "bun run src/executor/main.ts",
      env: { AUTO_URL: web.url, AUTO_MIRRORS_DIR: ".auto-state/mirrors" },
    });
    return { url: web.url };
  }),
);
