import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AutomationStore, type AutomationStoreShape } from "../../../core/stores.ts";
import {
  Automation,
  AutomationStorageError,
  EnvVar,
  SecretBinding,
} from "../../../domain/Automation.ts";
import { Trigger } from "../../../domain/Trigger.ts";
import { type D1Client, d1Query } from "./query.ts";

export const AUTOMATION_COLUMNS =
  "id, name, repo, ref, auto_dir AS autoDir, env, secrets, trigger, concurrency, max_attempts AS maxAttempts, dedupe, enabled, created_at AS createdAt, updated_at AS updatedAt";

/** A stored automation; the arrays and the trigger are JSON, `enabled` is 0/1. */
export const AutomationRow = Schema.Struct({
  ...Automation.fields,
  env: Schema.fromJsonString(Schema.Array(EnvVar)),
  secrets: Schema.fromJsonString(Schema.Array(SecretBinding)),
  trigger: Schema.fromJsonString(Trigger),
  enabled: Schema.BooleanFromBit,
});

export const makeD1AutomationStore = (raw: D1Client): AutomationStoreShape => {
  const query = d1Query(raw, (message) => new AutomationStorageError({ message }));
  const write = (sql: string, automation: Automation) =>
    query
      .run(
        raw
          .prepare(sql)
          .bind(
            automation.name,
            automation.repo,
            automation.ref,
            automation.autoDir,
            JSON.stringify(automation.env),
            JSON.stringify(automation.secrets),
            JSON.stringify(automation.trigger),
            automation.concurrency,
            automation.maxAttempts,
            automation.dedupe,
            automation.enabled ? 1 : 0,
            automation.createdAt,
            automation.updatedAt,
            automation.id,
          ),
      )
      .pipe(Effect.asVoid);

  return AutomationStore.of({
    insert: (automation) =>
      write(
        "INSERT INTO automations (name, repo, ref, auto_dir, env, secrets, trigger, concurrency, max_attempts, dedupe, enabled, created_at, updated_at, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        automation,
      ),
    update: (automation) =>
      write(
        "UPDATE automations SET name = ?, repo = ?, ref = ?, auto_dir = ?, env = ?, secrets = ?, trigger = ?, concurrency = ?, max_attempts = ?, dedupe = ?, enabled = ?, created_at = ?, updated_at = ? WHERE id = ?",
        automation,
      ),
    list: () =>
      query
        .all(
          raw.prepare(
            `SELECT ${AUTOMATION_COLUMNS} FROM automations ORDER BY created_at DESC, id DESC`,
          ),
        )
        .pipe(Effect.flatMap((rows) => query.decodeAll(AutomationRow, rows))),
    get: (id) =>
      query
        .first(raw.prepare(`SELECT ${AUTOMATION_COLUMNS} FROM automations WHERE id = ?`).bind(id))
        .pipe(
          Effect.flatMap((row) =>
            row === null ? Effect.succeed(undefined) : query.decode(AutomationRow, row),
          ),
        ),
    remove: ({ id, finishedAt }) =>
      query
        .batch([
          raw
            .prepare(
              "UPDATE runs SET status = 'cancelled', cancel_requested = 1, finished_at = ? WHERE automation_id = ? AND status = 'queued'",
            )
            .bind(finishedAt, id),
          raw.prepare("DELETE FROM automations WHERE id = ? RETURNING id").bind(id),
        ])
        .pipe(Effect.map(([, deleted = []]) => deleted.length > 0)),
  });
};
