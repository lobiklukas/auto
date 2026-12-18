import { describe, expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Exit, Fiber, Layer, Logger, Ref, Scope } from "effect";
import { TestClock } from "effect/testing";
import { Background, scopedBackground } from "./background.ts";

const startBackground = Effect.gen(function* () {
  const scope = yield* Scope.make();
  const context = yield* Layer.buildWithScope(scopedBackground("10 seconds"), scope);
  return { scope, background: Context.get(context, Background) };
});

const close = (scope: Scope.Closeable) =>
  Effect.forkChild(Scope.close(scope, Exit.void), { startImmediately: true });

describe("scopedBackground", () => {
  it.effect("returns at once, and closing its scope waits for running work", () =>
    Effect.gen(function* () {
      const { scope, background } = yield* startBackground;
      const gate = yield* Deferred.make<void>();
      const done = yield* Ref.make(false);
      yield* background.run(Deferred.await(gate).pipe(Effect.andThen(Ref.set(done, true))));
      expect(yield* Ref.get(done)).toBe(false);

      const closing = yield* close(scope);
      yield* TestClock.adjust("9 seconds");
      expect(closing.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(closing);
      expect(yield* Ref.get(done)).toBe(true);
    }),
  );

  it.effect("interrupts work still running when the drain time is up, with a warning", () => {
    const warnings: Array<unknown> = [];
    const warningLog = Logger.make(({ message, logLevel }) => {
      if (logLevel === "Warn") warnings.push(message);
    });
    return Effect.gen(function* () {
      const { scope, background } = yield* startBackground;
      const interrupted = yield* Ref.make(false);
      yield* background.run(
        Effect.never.pipe(Effect.onInterrupt(() => Ref.set(interrupted, true))),
      );
      const closing = yield* close(scope);
      yield* TestClock.adjust("9 seconds");
      expect(yield* Ref.get(interrupted)).toBe(false);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(closing);
      expect(yield* Ref.get(interrupted)).toBe(true);
      expect(warnings).toEqual([["interrupting 1 background task(s) still running after 10s"]]);
    }).pipe(Effect.provide(Logger.layer([warningLog])));
  });
});
