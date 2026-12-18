/**
 * Runs an effect after the response: `waitUntil` on Workers, a fiber in the
 * server's scope on a long-lived host. The effect must handle its own failures.
 */
import { Context, type Effect, Layer } from "effect";

export type BackgroundShape = {
  readonly run: (effect: Effect.Effect<void>) => Effect.Effect<void>;
};

export class Background extends Context.Service<Background, BackgroundShape>()("auto/Background") {}

/** Runs the effect before returning: deterministic for tests. */
export const inlineBackground: Layer.Layer<Background> = Layer.succeed(
  Background,
  Background.of({ run: (effect) => effect }),
);
