import { Effect, Schema } from "effect";
import { AutomationStore, type AutomationStoreShape } from "../../core/stores.ts";
import {
  Automation,
  AutomationStorageError,
  EnvVar,
  SecretBinding,
} from "../../domain/Automation.ts";
import { NotificationRule } from "../../domain/Notification.ts";
import { Trigger } from "../../domain/Trigger.ts";
import { type D1Client, d1Query } from "./query.ts";

export const AUTOMATION_COLUMNS =
  "id, name, repo, ref, auto_dir AS autoDir, env, secrets, trigger, notify, concurrency, max_attempts AS maxAttempts, dedupe, enabled, created_at AS createdAt, updated_at AS updatedAt";

/** A stored automation; the arrays, trigger and notify rule are JSON, `enabled` is 0/1. */
export const AutomationRow = Schema.Struct({
  ...Automation.fields,
  env: Schema.fromJsonString(Schema.Array(EnvVar)),
  secrets: Schema.fromJsonString(Schema.Array(SecretBinding)),
  trigger: Schema.fromJsonString(Trigger),
  notify: Schema.fromJsonString(Schema.NullOr(NotificationRule)),
  enabled: Schema.BooleanFromBit,
});

export const makeD1AutomationStore = (raw: D1Client): AutomationStoreShape => {
  const query = d1Query(raw, (message) => new AutomationStorageError({ message }));
  const write = Effect.fn("D1AutomationStore.write")(function* (
    sql: string,
    automation: Automation,
  ) {
    const row = yield* query.encode(AutomationRow, automation);
    return yield* query.run(
      raw
        .prepare(sql)
        .bind(
          row.name,
          row.repo,
          row.ref,
          row.autoDir,
          row.env,
          row.secrets,
          row.trigger,
          row.notify,
          row.concurrency,
          row.maxAttempts,
          row.dedupe,
          row.enabled,
          row.createdAt,
          row.updatedAt,
          row.id,
        ),
    );
  });

  return AutomationStore.of({
    insert: Effect.fn("D1AutomationStore.insert")(function* (automation) {
      yield* write(
        "INSERT INTO automations (name, repo, ref, auto_dir, env, secrets, trigger, notify, concurrency, max_attempts, dedupe, enabled, created_at, updated_at, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        automation,
      );
    }),
    update: Effect.fn("D1AutomationStore.update")(function* (automation) {
      const changes = yield* write(
        "UPDATE automations SET name = ?, repo = ?, ref = ?, auto_dir = ?, env = ?, secrets = ?, trigger = ?, notify = ?, concurrency = ?, max_attempts = ?, dedupe = ?, enabled = ?, created_at = ?, updated_at = ? WHERE id = ?",
        automation,
      );
      return changes > 0;
    }),
    list: Effect.fn("D1AutomationStore.list")(function* () {
      const rows = yield* query.all(
        raw.prepare(
          `SELECT ${AUTOMATION_COLUMNS} FROM automations ORDER BY created_at DESC, id DESC`,
        ),
      );
      return yield* query.decodeAll(AutomationRow, rows);
    }),
    get: Effect.fn("D1AutomationStore.get")(function* (id) {
      const row = yield* query.first(
        raw.prepare(`SELECT ${AUTOMATION_COLUMNS} FROM automations WHERE id = ?`).bind(id),
      );
      return row === null ? undefined : yield* query.decode(AutomationRow, row);
    }),
    remove: Effect.fn("D1AutomationStore.remove")(function* ({ id, finishedAt }) {
      const [, deleted = []] = yield* query.batch([
        raw
          .prepare(
            "UPDATE runs SET status = 'cancelled', cancel_requested = 1, finished_at = ? WHERE automation_id = ? AND status = 'queued'",
          )
          .bind(finishedAt, id),
        raw.prepare("DELETE FROM automations WHERE id = ? RETURNING id").bind(id),
        raw.prepare("DELETE FROM schedule_state WHERE automation_id = ?").bind(id),
      ]);
      return deleted.length > 0;
    }),
  });
};
