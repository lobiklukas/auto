/**
 * Pure rules shared by create and patch: the defaults of a new automation, the
 * PATCH merge, and the checks that span fields.
 */
import { Result } from "effect";
import {
  type Automation,
  type AutomationInput,
  type AutomationPatch,
  bindingEnv,
  DEFAULT_AUTO_DIR,
  DEFAULT_CONCURRENCY,
  DEFAULT_DEDUPE,
  DEFAULT_MAX_ATTEMPTS,
} from "../domain/Automation.ts";
import { DEFAULT_TRIGGER } from "../domain/Trigger.ts";

/** Everything an operator sets on an automation. */
export type AutomationFields = Omit<Automation, "id" | "createdAt" | "updatedAt">;

export const fieldsFromInput = (input: AutomationInput): AutomationFields => ({
  name: input.name,
  repo: input.repo,
  ref: input.ref ?? null,
  autoDir: input.autoDir ?? DEFAULT_AUTO_DIR,
  env: input.env ?? [],
  secrets: input.secrets ?? [],
  trigger: input.trigger ?? DEFAULT_TRIGGER,
  notify: input.notify ?? null,
  concurrency: input.concurrency ?? DEFAULT_CONCURRENCY,
  maxAttempts: input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
  dedupe: input.dedupe ?? DEFAULT_DEDUPE,
  enabled: input.enabled ?? true,
});

export const fieldsWithPatch = (
  current: AutomationFields,
  patch: AutomationPatch,
): AutomationFields => ({
  name: patch.name ?? current.name,
  repo: patch.repo ?? current.repo,
  ref: patch.ref === undefined ? current.ref : patch.ref,
  autoDir: patch.autoDir ?? current.autoDir,
  env: patch.env ?? current.env,
  secrets: patch.secrets ?? current.secrets,
  trigger: patch.trigger ?? current.trigger,
  notify: patch.notify === undefined ? current.notify : patch.notify,
  concurrency: patch.concurrency ?? current.concurrency,
  maxAttempts: patch.maxAttempts ?? current.maxAttempts,
  dedupe: patch.dedupe ?? current.dedupe,
  enabled: patch.enabled ?? current.enabled,
});

/** The rules across fields; each field's own rules are in its Schema (`domain/Automation.ts`). */
const checkNames = (fields: AutomationFields): string | undefined => {
  const plain = new Set<string>();
  for (const { key } of fields.env) {
    if (plain.has(key)) return `env variable "${key}" is declared twice`;
    plain.add(key);
  }
  const bound = new Set<string>();
  for (const binding of fields.secrets) {
    const name = bindingEnv(binding);
    if (bound.has(name)) return `two secret bindings set the env variable "${name}"`;
    if (plain.has(name)) return `secret env name "${name}" is also a plain env variable`;
    bound.add(name);
  }
  return undefined;
};

/** A blank `ref` is the default branch, stored as null. */
export const normalizeFields = (fields: AutomationFields): AutomationFields => ({
  ...fields,
  ref: fields.ref === "" ? null : fields.ref,
});

/**
 * Checks the merged fields as a whole, so a patch can never produce an
 * automation a create would refuse, and normalizes them. The failure is the
 * message of an InvalidAutomation.
 */
export const validateFields = (
  fields: AutomationFields,
): Result.Result<AutomationFields, string> => {
  const problem = checkNames(fields);
  if (problem !== undefined) return Result.fail(problem);
  return Result.succeed(normalizeFields(fields));
};
