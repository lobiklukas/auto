/**
 * Shared secrets: create, rotate, describe and delete them, and resolve their
 * values for the trigger verification and for claimed runs. Values are only
 * held encrypted; the `Secret` records the API returns never carry them.
 */
import { Context, Effect, Layer } from "effect";
import type { Automation, AutomationStorageError } from "../domain/Automation.ts";
import type { AutomationId, SecretId } from "../domain/Ids.ts";
import {
  type Secret,
  SecretInUse,
  type SecretInput,
  SecretNameTaken,
  SecretNotFound,
  SecretStorageError,
  type SecretUpdate,
  type SecretValue,
} from "../domain/Secret.ts";
import { triggerSecretNames } from "../domain/Trigger.ts";
import { mintSecretId } from "./ids.ts";
import { SecretCipher, type SecretCipherError } from "./secretCipher.ts";
import { AutomationStore, type SecretChange, SecretStore, type StoredSecret } from "./stores.ts";
import { nowIso } from "./time.ts";

type SecretsError = SecretStorageError | AutomationStorageError;

export type SecretsShape = {
  readonly list: () => Effect.Effect<ReadonlyArray<Secret>, SecretsError>;
  readonly get: (id: SecretId) => Effect.Effect<Secret, SecretNotFound | SecretsError>;
  readonly create: (input: SecretInput) => Effect.Effect<Secret, SecretNameTaken | SecretsError>;
  readonly update: (
    id: SecretId,
    update: SecretUpdate,
  ) => Effect.Effect<Secret, SecretNotFound | SecretsError>;
  /** Fails with SecretInUse while an automation binds the secret or its trigger names it. */
  readonly remove: (
    id: SecretId,
  ) => Effect.Effect<void, SecretNotFound | SecretInUse | SecretsError>;
  /** Decrypts the named secrets. Unknown names are absent from the result. */
  readonly reveal: (
    names: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, SecretValue>, SecretStorageError>;
  /**
   * Sets the secrets' `lastUsedAt`, once they were actually used: handed to a
   * claimed run, or matched by a hook request.
   */
  readonly markUsed: (names: ReadonlyArray<string>) => Effect.Effect<void, SecretStorageError>;
};

export class Secrets extends Context.Service<Secrets, SecretsShape>()("auto/Secrets") {}

/** Every secret name an automation reads: its bindings, its trigger's and its notification webhook's. */
export const automationSecretNames = (
  automation: Pick<Automation, "secrets" | "trigger" | "notify">,
): ReadonlyArray<string> => [
  ...new Set([
    ...automation.secrets.map((binding) => binding.secret),
    ...triggerSecretNames(automation.trigger),
    ...(automation.notify === null ? [] : [automation.notify.secret]),
  ]),
];

const cipherFailure = (error: SecretCipherError) =>
  new SecretStorageError({ message: error.message });

const make = Effect.gen(function* () {
  const store = yield* SecretStore;
  const automations = yield* AutomationStore;
  const cipher = yield* SecretCipher;

  const usersOf = (stored: StoredSecret, all: ReadonlyArray<Automation>): AutomationId[] =>
    all
      .filter((automation) => automationSecretNames(automation).includes(stored.name))
      .map((automation) => automation.id);

  const toSecret = (stored: StoredSecret, all: ReadonlyArray<Automation>): Secret => ({
    id: stored.id,
    name: stored.name,
    description: stored.description,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    lastUsedAt: stored.lastUsedAt,
    usedBy: usersOf(stored, all),
  });

  const find = Effect.fn("Secrets.find")(function* (id: SecretId) {
    const stored = yield* store.get(id);
    if (stored === undefined) return yield* new SecretNotFound({ id });
    return stored;
  });

  const list = Effect.fn("Secrets.list")(function* () {
    const [secrets, all] = yield* Effect.all([store.list(), automations.list()]);
    return secrets.map((stored) => toSecret(stored, all));
  });

  const get = Effect.fn("Secrets.get")(function* (id: SecretId) {
    const stored = yield* find(id);
    return toSecret(stored, yield* automations.list());
  });

  // The name and value rules are in the `SecretInput` / `SecretUpdate` schemas.
  const create = Effect.fn("Secrets.create")(function* (input: SecretInput) {
    const sealed = yield* cipher.encrypt(input.value).pipe(Effect.mapError(cipherFailure));
    const now = yield* nowIso;
    const stored: StoredSecret = {
      id: yield* mintSecretId,
      name: input.name,
      description: input.description?.trim() ?? "",
      ciphertext: sealed.ciphertext,
      iv: sealed.iv,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: null,
    };
    const inserted = yield* store.insert(stored);
    if (!inserted) return yield* new SecretNameTaken({ name: input.name });
    return toSecret(stored, []);
  });

  const update = Effect.fn("Secrets.update")(function* (id: SecretId, change: SecretUpdate) {
    const stored = yield* find(id);
    const sealed =
      change.value === undefined
        ? { ciphertext: stored.ciphertext, iv: stored.iv }
        : yield* cipher.encrypt(change.value).pipe(Effect.mapError(cipherFailure));
    const written: SecretChange = {
      id,
      ...sealed,
      description: change.description?.trim() ?? stored.description,
      updatedAt: yield* nowIso,
    };
    // A delete can land between the read and the write.
    const found = yield* store.update(written);
    if (!found) return yield* new SecretNotFound({ id });
    return toSecret({ ...stored, ...written }, yield* automations.list());
  });

  const remove = Effect.fn("Secrets.remove")(function* (id: SecretId) {
    const stored = yield* find(id);
    const usedBy = usersOf(stored, yield* automations.list());
    if (usedBy.length > 0) return yield* new SecretInUse({ id, usedBy });
    yield* store.remove(id);
  });

  const reveal = Effect.fn("Secrets.reveal")(function* (names: ReadonlyArray<string>) {
    if (names.length === 0) return new Map<string, SecretValue>();
    const stored = yield* store.getByNames(names);
    const values = yield* Effect.forEach(stored, (secret) =>
      cipher.decrypt(secret).pipe(
        Effect.map((value): [string, SecretValue] => [secret.name, value]),
        Effect.mapError(
          (error) => new SecretStorageError({ message: `secret ${secret.name}: ${error.message}` }),
        ),
      ),
    );
    return new Map(values);
  });

  const markUsed = Effect.fn("Secrets.markUsed")(function* (names: ReadonlyArray<string>) {
    if (names.length === 0) return;
    yield* store.markUsed(names, yield* nowIso);
  });

  return Secrets.of({ list, get, create, update, remove, reveal, markUsed });
});

export const SecretsLive = Layer.effect(Secrets, make);
