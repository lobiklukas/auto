/**
 * Application operations for automations: validate input, mint an id, and keep
 * the record in the AutomationStore.
 */
import { Clock, Context, Effect, Layer } from "effect";
import {
  type Automation,
  type AutomationError,
  type AutomationInput,
  AUTO_DIR_PATTERN,
  AutomationNotFound,
  DEFAULT_AUTO_DIR,
  InvalidAutomation,
  MAX_AUTOMATION_NAME_CHARS,
  type AutomationStorageError,
} from "../domain/Automation.ts";
import type { AutomationId } from "../domain/Ids.ts";
import { mintAutomationId } from "./ids.ts";
import { AutomationStore } from "./stores.ts";

export type AutomationsShape = {
  readonly create: (input: AutomationInput) => Effect.Effect<Automation, AutomationError>;
  readonly list: () => Effect.Effect<ReadonlyArray<Automation>, AutomationStorageError>;
  readonly get: (id: AutomationId) => Effect.Effect<Automation, AutomationError>;
  readonly remove: (id: AutomationId) => Effect.Effect<void, AutomationError>;
};

export class Automations extends Context.Service<Automations, AutomationsShape>()(
  "auto/Automations",
) {}

const make = Effect.gen(function* () {
  const store = yield* AutomationStore;

  const create = Effect.fn("Automations.create")(function* (input: AutomationInput) {
    const name = input.name.trim();
    if (name.length === 0) return yield* new InvalidAutomation({ message: "name is required" });
    if (name.length > MAX_AUTOMATION_NAME_CHARS) {
      return yield* new InvalidAutomation({
        message: `name must be at most ${MAX_AUTOMATION_NAME_CHARS} characters`,
      });
    }
    const repo = input.repo.trim();
    if (repo.length === 0) return yield* new InvalidAutomation({ message: "repo is required" });
    const autoDir = (input.autoDir ?? DEFAULT_AUTO_DIR).trim();
    if (autoDir.length === 0) {
      return yield* new InvalidAutomation({ message: "autoDir cannot be empty" });
    }
    if (!AUTO_DIR_PATTERN.test(autoDir)) {
      return yield* new InvalidAutomation({
        message: "autoDir must be a relative folder inside the repository",
      });
    }
    const env: Array<{ key: string; value: string }> = [];
    const seen = new Set<string>();
    for (const entry of input.env ?? []) {
      const key = entry.key.trim();
      if (key.length === 0) {
        return yield* new InvalidAutomation({ message: "env variable name cannot be empty" });
      }
      if (seen.has(key)) {
        return yield* new InvalidAutomation({ message: `env variable "${key}" is declared twice` });
      }
      seen.add(key);
      env.push({ key, value: entry.value });
    }

    const id = yield* mintAutomationId;
    const millis = yield* Clock.currentTimeMillis;
    const createdAt = new Date(millis).toISOString();
    const automation: Automation = { id, name, repo, autoDir, env, createdAt };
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

  const remove = Effect.fn("Automations.remove")(function* (id: AutomationId) {
    const found = yield* store.get(id);
    if (found === undefined) return yield* new AutomationNotFound({ id });
    yield* store.remove(id);
  });

  return Automations.of({ create, list, get, remove });
});

export const AutomationsLive = Layer.effect(Automations, make);
