/** One mutex per key (a mirror, an image tag), dropped once no fiber holds or waits for it. */
import { Effect, RcMap, Scope, Semaphore } from "effect";

export type KeyedMutex = <A, E, R>(
  key: string,
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, R>;

export const makeKeyedMutex: Effect.Effect<KeyedMutex, never, Scope.Scope> = Effect.gen(
  function* () {
    const locks = yield* RcMap.make({ lookup: (_key: string) => Semaphore.make(1) });
    return <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
      Effect.scopedWith((scope) =>
        RcMap.get(locks, key).pipe(
          Scope.provide(scope),
          Effect.flatMap((lock) => Semaphore.withPermit(lock, effect)),
        ),
      );
  },
);
