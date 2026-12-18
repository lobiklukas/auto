/**
 * Pure validation shared by create and patch: the merged fields of an
 * automation are checked and normalized as a whole, so a patch can never
 * produce an automation a create would refuse.
 */
import { Result } from "effect";
import {
  AUTO_DIR_PATTERN,
  type Automation,
  type AutomationInput,
  type AutomationPatch,
  bindingEnv,
  DEFAULT_AUTO_DIR,
  DEFAULT_CONCURRENCY,
  DEFAULT_DEDUPE,
  DEFAULT_MAX_ATTEMPTS,
  ENV_NAME_PATTERN,
  type EnvVar,
  MAX_ATTEMPTS_LIMIT,
  MAX_AUTOMATION_NAME_CHARS,
  MAX_CONCURRENCY,
  type SecretBinding,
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
  concurrency: patch.concurrency ?? current.concurrency,
  maxAttempts: patch.maxAttempts ?? current.maxAttempts,
  dedupe: patch.dedupe ?? current.dedupe,
  enabled: patch.enabled ?? current.enabled,
});

const fail = (message: string) => Result.fail(message);

const isIntBetween = (value: number, min: number, max: number) =>
  Number.isInteger(value) && value >= min && value <= max;

const normalizeEnv = (env: ReadonlyArray<EnvVar>): Result.Result<EnvVar[], string> => {
  const normalized: EnvVar[] = [];
  for (const entry of env) {
    const key = entry.key.trim();
    if (key.length === 0) return fail("env variable name cannot be empty");
    if (!ENV_NAME_PATTERN.test(key)) return fail(`env variable "${key}" is not a valid name`);
    if (normalized.some((existing) => existing.key === key)) {
      return fail(`env variable "${key}" is declared twice`);
    }
    normalized.push({ key, value: entry.value });
  }
  return Result.succeed(normalized);
};

const normalizeBindings = (
  bindings: ReadonlyArray<SecretBinding>,
  env: ReadonlyArray<EnvVar>,
): Result.Result<SecretBinding[], string> => {
  const normalized: SecretBinding[] = [];
  for (const binding of bindings) {
    const envName = binding.env?.trim();
    const next: SecretBinding =
      envName === undefined || envName === ""
        ? { secret: binding.secret }
        : { secret: binding.secret, env: envName };
    const name = bindingEnv(next);
    if (!ENV_NAME_PATTERN.test(name)) return fail(`secret env name "${name}" is not a valid name`);
    if (normalized.some((existing) => bindingEnv(existing) === name)) {
      return fail(`two secret bindings set the env variable "${name}"`);
    }
    if (env.some((entry) => entry.key === name)) {
      return fail(`secret env name "${name}" is also a plain env variable`);
    }
    normalized.push(next);
  }
  return Result.succeed(normalized);
};

/** Checks and normalizes (trims) the fields; the failure is the message of an InvalidAutomation. */
export const validateFields = (
  fields: AutomationFields,
): Result.Result<AutomationFields, string> => {
  const name = fields.name.trim();
  if (name.length === 0) return fail("name is required");
  if (name.length > MAX_AUTOMATION_NAME_CHARS) {
    return fail(`name must be at most ${MAX_AUTOMATION_NAME_CHARS} characters`);
  }
  const repo = fields.repo.trim();
  if (repo.length === 0) return fail("repo is required");
  const ref = fields.ref === null || fields.ref.trim() === "" ? null : fields.ref.trim();
  const autoDir = fields.autoDir.trim();
  if (autoDir.length === 0) return fail("autoDir cannot be empty");
  if (!AUTO_DIR_PATTERN.test(autoDir)) {
    return fail("autoDir must be a relative folder inside the repository");
  }
  if (!isIntBetween(fields.concurrency, 1, MAX_CONCURRENCY)) {
    return fail(`concurrency must be an integer from 1 to ${MAX_CONCURRENCY}`);
  }
  if (!isIntBetween(fields.maxAttempts, 1, MAX_ATTEMPTS_LIMIT)) {
    return fail(`maxAttempts must be an integer from 1 to ${MAX_ATTEMPTS_LIMIT}`);
  }
  return Result.flatMap(normalizeEnv(fields.env), (env) =>
    Result.map(normalizeBindings(fields.secrets, env), (secrets) => ({
      ...fields,
      name,
      repo,
      ref,
      autoDir,
      env,
      secrets,
    })),
  );
};
