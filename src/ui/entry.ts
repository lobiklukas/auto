import "@fontsource-variable/inter";
import "@fontsource/ibm-plex-mono";
import "./styles.css";

import { DevTools } from "@effect/ui-devtools";
import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { ApiClient } from "@/api";
import { App } from "@/App";

const root = document.getElementById("root");

if (root !== null) {
  const platform = Layer.mergeAll(
    ApiClient.layer,
    import.meta.env.DEV ? DevTools.layer({ position: "BottomRight" }) : Layer.empty,
  );
  const Main = Layer.suspend(() => BrowserHost.mount(App, {}, root).pipe(Layer.provide(platform)));
  Layer.launch(Main).pipe(Effect.runFork);
}
