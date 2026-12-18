-- v1: queued runs with leases, chunked logs, secrets and deliveries (docs/plans/contract.md).
-- Upgrades a 0001 database in place: automations gain the v1 columns with their defaults, and
-- every 0001 run is kept as a finished run whose stdout/stderr become its first log chunks.

ALTER TABLE automations ADD COLUMN ref TEXT;
ALTER TABLE automations ADD COLUMN secrets TEXT NOT NULL DEFAULT '[]';
ALTER TABLE automations ADD COLUMN trigger TEXT NOT NULL DEFAULT '{"kind":"http"}';
ALTER TABLE automations ADD COLUMN concurrency INTEGER NOT NULL DEFAULT 1;
ALTER TABLE automations ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 3;
ALTER TABLE automations ADD COLUMN dedupe TEXT NOT NULL DEFAULT 'active';
ALTER TABLE automations ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE automations ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
UPDATE automations SET updated_at = created_at;

CREATE TABLE secrets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE run_logs (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  stream TEXT NOT NULL,
  text TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE runs_v1 (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL,
  delivery_id TEXT,
  status TEXT NOT NULL,
  event TEXT NOT NULL DEFAULT 'null',
  dedupe_key TEXT,
  attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  worker_id TEXT,
  lease_expires_at TEXT,
  exit_code INTEGER,
  error TEXT,
  queued_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

-- A 0001 run still `running` had its process tied to a request that is long gone.
INSERT INTO runs_v1 (id, automation_id, status, event, attempt, max_attempts, exit_code, error,
                     queued_at, started_at, finished_at)
SELECT id, automation_id,
       CASE WHEN status = 'running' THEN 'interrupted' ELSE status END,
       event, 1, 1, exit_code,
       CASE WHEN status = 'running' THEN COALESCE(error, 'interrupted by the v1 upgrade') ELSE error END,
       started_at, started_at, COALESCE(finished_at, started_at)
FROM runs;

INSERT INTO run_logs (run_id, seq, stream, text, at)
SELECT id, 1, 'stdout', stdout, COALESCE(finished_at, started_at) FROM runs WHERE stdout <> '';
INSERT INTO run_logs (run_id, seq, stream, text, at)
SELECT id, CASE WHEN stdout <> '' THEN 2 ELSE 1 END, 'stderr', stderr, COALESCE(finished_at, started_at)
FROM runs WHERE stderr <> '';

DROP TABLE runs;
ALTER TABLE runs_v1 RENAME TO runs;

CREATE INDEX runs_by_status ON runs (status, queued_at, id);
CREATE INDEX runs_by_automation ON runs (automation_id, status);
CREATE INDEX runs_by_dedupe_key ON runs (automation_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX runs_by_queued_at ON runs (queued_at DESC, id DESC);

CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  received_at TEXT NOT NULL,
  evaluated_at TEXT,
  headers TEXT NOT NULL DEFAULT '{}',
  body TEXT NOT NULL DEFAULT 'null',
  event TEXT NOT NULL DEFAULT 'null',
  dedupe_key TEXT,
  run_id TEXT
);

CREATE INDEX deliveries_by_automation ON deliveries (automation_id, received_at DESC);
CREATE INDEX deliveries_by_received_at ON deliveries (received_at DESC, id DESC);
