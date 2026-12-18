/** The SQL of a run's lease, shared by the run and log stores' lease-guarded writes. */

/** A `runs` condition: `?1` (run id) is running under the lease of `?2` (worker id) and `?3` (attempt). */
export const HELD_UNDER_LEASE =
  "id = ?1 AND status = 'running' AND worker_id = ?2 AND attempt = ?3";

/** The same condition from any table: the run `?1` is held under the lease of `?2` and `?3`. */
export const LEASE_HELD = `EXISTS (SELECT 1 FROM runs WHERE ${HELD_UNDER_LEASE})`;
