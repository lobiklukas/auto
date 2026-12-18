/**
 * Runs an effect after the response: `waitUntil` on Workers, a fiber in the
 * server's scope on a long-lived host. The effect must handle its own failures.
 */
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";

export type BackgroundShape = {
  readonly run: (effect: Effect.Effect<void>) => Effect.Effect<void>;
};

export class Background extends Context.Service<Background, BackgroundShape>()("auto/Background") {}

/** Runs the effect before returning: deterministic for tests. */
export const inlineBackground: Layer.Layer<Background> = Layer.succeed(
  Background,
  Background.of({ run: (effect) => effect }),
);

/**
 * Forks each effect into the layer's scope. Closing the scope gives running
 * work up to `drain` to finish, then interrupts what is left.
 */
export const scopedBackground = (drain: Duration.Input): Layer.Layer<Background> =>
  Layer.effect(
    Background,
    Effect.gen(function* () {
      const fibers = yield* FiberSet.make<void, never>();
      yield* Effect.addFinalizer(() =>
        FiberSet.awaitEmpty(fibers).pipe(
          Effect.timeoutOrElse({
            duration: drain,
            orElse: () =>
              FiberSet.size(fibers).pipe(
                Effect.flatMap((running) =>
                  Effect.logWarning(
                    `interrupting ${running} background task(s) still running after ${Duration.format(Duration.fromInputUnsafe(drain))}`,
                  ),
                ),
              ),
          }),
        ),
      );
      return Background.of({ run: (effect) => FiberSet.run(fibers, effect).pipe(Effect.asVoid) });
    }),
  );
