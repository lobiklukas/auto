-- Run notifications: an automation's webhook rule (JSON, 'null' = off), and each
-- attempt to send a notification about a run that ended failed or interrupted.
ALTER TABLE automations ADD COLUMN notify TEXT NOT NULL DEFAULT 'null';

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  secret TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  attempted_at TEXT NOT NULL
);

CREATE INDEX notifications_by_run ON notifications (run_id, attempted_at DESC);
CREATE INDEX notifications_by_automation ON notifications (automation_id, attempted_at DESC);
