-- A run's structured result: the JSON the workflow wrote to $AUTO_STATE_DIR/result.json.
ALTER TABLE runs ADD COLUMN result TEXT NOT NULL DEFAULT 'null';
