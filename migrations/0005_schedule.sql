-- The latest scheduled slot each automation has claimed, ISO UTC, so two
-- tickers never fire the same slot and a missed slot is not replayed.
CREATE TABLE schedule_state (
  automation_id TEXT PRIMARY KEY,
  last_slot TEXT NOT NULL
);
