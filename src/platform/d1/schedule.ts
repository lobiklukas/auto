import { Effect } from "effect";
import { ScheduleStore, type ScheduleStoreShape } from "../../core/stores.ts";
import { ScheduleState, ScheduleStorageError } from "../../domain/Schedule.ts";
import { type D1Client, d1Query } from "./query.ts";

const COLUMNS = "automation_id AS automationId, last_slot AS lastSlot";

const CLAIM_SLOT = `INSERT INTO schedule_state (automation_id, last_slot) VALUES (?1, ?2)
ON CONFLICT(automation_id) DO UPDATE SET last_slot = excluded.last_slot
WHERE schedule_state.last_slot < excluded.last_slot
RETURNING automation_id AS automationId, last_slot AS lastSlot`;

export const makeD1ScheduleStore = (raw: D1Client): ScheduleStoreShape => {
  const query = d1Query(raw, (message) => new ScheduleStorageError({ message }));
  return ScheduleStore.of({
    claimSlot: Effect.fn("D1ScheduleStore.claimSlot")(function* ({ automationId, slot }) {
      const rows = yield* query.decodeAll(
        ScheduleState,
        yield* query.all(raw.prepare(CLAIM_SLOT).bind(automationId, slot)),
      );
      return rows.length > 0;
    }),
    get: Effect.fn("D1ScheduleStore.get")(function* (automationId) {
      const row = yield* query.first(
        raw
          .prepare(`SELECT ${COLUMNS} FROM schedule_state WHERE automation_id = ?`)
          .bind(automationId),
      );
      return row === null ? undefined : yield* query.decode(ScheduleState, row);
    }),
  });
};
