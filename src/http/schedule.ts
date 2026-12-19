/** The schedule tick route: runs one scheduler pass now (used by ops and tests). */
import { Effect } from "effect";
import { Scheduler } from "../core/scheduler.ts";
import { ScheduleTickResult } from "../domain/Schedule.ts";
import { PATTERNS } from "../routes.ts";
import { adminRoute } from "./auth.ts";
import { json } from "./respond.ts";

const tick = adminRoute(
  "POST",
  PATTERNS.scheduleTick,
  Effect.gen(function* () {
    const scheduler = yield* Scheduler;
    return yield* json(ScheduleTickResult, yield* scheduler.tick());
  }),
);

export const scheduleRoutes = tick;
