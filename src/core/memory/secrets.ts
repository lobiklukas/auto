import { Effect, Layer, Ref } from "effect";
import { SecretStore, type StoredSecret } from "../stores.ts";

/** In-memory SecretStore for tests (Ref operations cannot fail). */
export const memorySecretStore: Layer.Layer<SecretStore> = Layer.effect(
  SecretStore,
  Effect.gen(function* () {
    const rows = yield* Ref.make(new Map<string, StoredSecret>());
    return SecretStore.of({
      insert: (secret) =>
        Ref.modify(rows, (map) =>
          [...map.values()].some((existing) => existing.name === secret.name)
            ? [false, map]
            : [true, new Map(map).set(secret.id, secret)],
        ),
      update: (change) =>
        Ref.modify(rows, (map): [boolean, Map<string, StoredSecret>] => {
          const current = map.get(change.id);
          return current === undefined
            ? [false, map]
            : [true, new Map(map).set(change.id, { ...current, ...change })];
        }),
      list: () =>
        Ref.get(rows).pipe(
          Effect.map((map) => [...map.values()].sort((a, b) => a.name.localeCompare(b.name))),
        ),
      get: (id) => Ref.get(rows).pipe(Effect.map((map) => map.get(id))),
      getByNames: (names) =>
        Ref.get(rows).pipe(
          Effect.map((map) => [...map.values()].filter((secret) => names.includes(secret.name))),
        ),
      remove: (id) =>
        Ref.update(rows, (map) => {
          const next = new Map(map);
          next.delete(id);
          return next;
        }),
      markUsed: (names, at) =>
        Ref.update(
          rows,
          (map) =>
            new Map(
              [...map].map(([id, secret]) => [
                id,
                names.includes(secret.name) ? { ...secret, lastUsedAt: at } : secret,
              ]),
            ),
        ),
    });
  }),
);
