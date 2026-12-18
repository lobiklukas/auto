/**
 * Application operations for automations: validate the fields (including that
 * every secret they name exists), mint ids, and keep the record in the store.
 */
import { Context, Effect, Layer, Result } from "effect";
import {
  type Automation,
  type AutomationInput,
  AutomationNotFound,
  type AutomationPatch,
  type AutomationStorageError,
  InvalidAutomation,
} from "../domain/Automation.ts";
import type { AutomationId } from "../domain/Ids.ts";
import type { RunStorageError } from "../domain/Run.ts";
import type { SecretStorageError } from "../domain/Secret.ts";
import {
  type AutomationFields,
  fieldsFromInput,
  fieldsWithPatch,
  validateFields,
} from "./automationRules.ts";
import { mintAutomationId } from "./ids.ts";
import { automationSecretNames } from "./secrets.ts";
import { AutomationStore, RunStore, SecretStore } from "./stores.ts";
import { nowIso } from "./time.ts";

type WriteError = InvalidAutomation | AutomationStorageError | SecretStorageError;

export type AutomationsShape = {
  readonly create: (input: AutomationInput) => Effect.Effect<Automation, WriteError>;
  readonly list: () => Effect.Effect<ReadonlyArray<Automation>, AutomationStorageError>;
  readonly get: (
    id: AutomationId,
  ) => Effect.Effect<Automation, AutomationNotFound | AutomationStorageError>;
  readonly patch: (
    id: AutomationId,
    patch: AutomationPatch,
  ) => Effect.Effect<Automation, AutomationNotFound | WriteError>;
  /** Removes the automation and cancels its queued runs; running ones finish. */
  readonly remove: (
    id: AutomationId,
  ) => Effect.Effect<void, AutomationNotFound | AutomationStorageError | RunStorageError>;
};

export class Automations extends Context.Service<Automations, AutomationsShape>()(
  "auto/Automations",
) {}

const make = Effect.gen(function* () {
  const store = yield* AutomationStore;
  const secrets = yield* SecretStore;
  const runs = yield* RunStore;

  const validate = Effect.fn("Automations.validate")(function* (fields: AutomationFields) {
    const checked = validateFields(fields);
    if (Result.isFailure(checked)) {
      return yield* new InvalidAutomation({ message: checked.failure });
    }
    const valid = checked.success;
    const names = automationSecretNames(valid);
    const known = new Set((yield* secrets.getByNames(names)).map((secret) => secret.name));
    const unknown = names.filter((name) => !known.has(name));
    if (unknown.length > 0) {
      return yield* new InvalidAutomation({ message: `unknown secret: ${unknown.join(", ")}` });
    }
    return valid;
  });

  const create = Effect.fn("Automations.create")(function* (input: AutomationInput) {
    const fields = yield* validate(fieldsFromInput(input));
    const now = yield* nowIso;
    const automation: Automation = {
      ...fields,
      id: yield* mintAutomationId,
      createdAt: now,
      updatedAt: now,
    };
    yield* store.insert(automation);
    return automation;
  });

  const list = Effect.fn("Automations.list")(function* () {
    return yield* store.list();
  });

  const get = Effect.fn("Automations.get")(function* (id: AutomationId) {
    const found = yield* store.get(id);
    if (found === undefined) return yield* new AutomationNotFound({ id });
    return found;
  });

  const patch = Effect.fn("Automations.patch")(function* (
    id: AutomationId,
    change: AutomationPatch,
  ) {
    const current = yield* get(id);
    const fields = yield* validate(fieldsWithPatch(current, change));
    const updated: Automation = { ...current, ...fields, updatedAt: yield* nowIso };
    yield* store.update(updated);
    return updated;
  });

  const remove = Effect.fn("Automations.remove")(function* (id: AutomationId) {
    yield* get(id);
    yield* store.remove(id);
    // Removing first means a run queued meanwhile is an orphan too: this sweep or
    // the one before the next claim cancels it.
    yield* runs.cancelOrphaned(yield* nowIso);
  });

  return Automations.of({ create, list, get, patch, remove });
});

export const AutomationsLive = Layer.effect(Automations, make);
