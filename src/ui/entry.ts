import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";

import { DevTools } from "@effect/ui-devtools";
import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";
import { App } from "@/App";
import { AutoClient } from "../client/AutoClient.ts";
import { AppRoute } from "./routes.ts";
import { Session, sessionHttpClient } from "./session/Session.ts";

const root = document.getElementById("root");

if (root !== null) {
  // The HTTP client signs the session out on a 401, so `Session` sits below it, and the entry
  // that provides the HTTP client provides both, rather than the root.
  const client = AutoClient.layerNoDeps({ baseUrl: "" }).pipe(Layer.provide(sessionHttpClient));
  const platform = Layer.mergeAll(
    client,
    BrowserRouter.layer({ routes: AppRoute }),
    import.meta.env.DEV ? DevTools.layer({ position: "BottomRight" }) : Layer.empty,
  ).pipe(Layer.provideMerge(Session.layer));
  const Main = Layer.suspend(() =>
    BrowserHost.mount(App, Router.props(AppRoute), root).pipe(Layer.provide(platform)),
  );
  Layer.launch(Main).pipe(Effect.runFork);
}
