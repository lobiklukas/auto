-- A run's trace: one OpenTelemetry span per row, in arrival order. `span` is
-- the rest of the span as JSON (name, times, status, attributes, events).
CREATE TABLE run_spans (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  trace_id TEXT NOT NULL,
  span_id TEXT NOT NULL,
  span TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);

-- A worker may ship a span twice; the first write wins.
CREATE UNIQUE INDEX run_spans_by_span ON run_spans (run_id, trace_id, span_id);
