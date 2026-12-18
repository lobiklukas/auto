CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  repo TEXT NOT NULL,
  ref TEXT,
  auto_dir TEXT NOT NULL,
  env TEXT NOT NULL DEFAULT '[]',
  secrets TEXT NOT NULL DEFAULT '[]',
  trigger TEXT NOT NULL DEFAULT '{"kind":"http"}',
  concurrency INTEGER NOT NULL DEFAULT 1,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  dedupe TEXT NOT NULL DEFAULT 'active',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS secrets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS runs (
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

CREATE INDEX IF NOT EXISTS runs_by_status ON runs (status, queued_at, id);
CREATE INDEX IF NOT EXISTS runs_by_automation ON runs (automation_id, status);
CREATE INDEX IF NOT EXISTS runs_by_dedupe_key ON runs (automation_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS runs_by_queued_at ON runs (queued_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS run_logs (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  stream TEXT NOT NULL,
  text TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE IF NOT EXISTS deliveries (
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

CREATE INDEX IF NOT EXISTS deliveries_by_automation ON deliveries (automation_id, received_at DESC);
CREATE INDEX IF NOT EXISTS deliveries_by_received_at ON deliveries (received_at DESC, id DESC);
