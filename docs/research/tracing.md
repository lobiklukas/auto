# Tracing: what auto took from motel, Sentry and OpenTelemetry

Read in December 2026, while adding the run trace. The behavior itself is in
[`../plans/contract.md`](../plans/contract.md) (Trace).

## Sources

- [motel](https://github.com/kitlangton/motel) at `3118621`: Kit Langton's local OpenTelemetry server and viewer for
  development (OTLP/HTTP in, SQLite, a TUI, a web UI and an HTTP API for agents).
- [Sentry: AI Agents module](https://develop.sentry.dev/sdk/telemetry/traces/modules/ai-agents/) and
  [direct OTLP traces](https://docs.sentry.io/concepts/otlp/direct/traces/).
- [OTLP file exporter](https://opentelemetry.io/docs/specs/otel/protocol/file-exporter/) (status: Development).

## Taken

- **The file format.** The file exporter's JSON lines are the interface between a workflow and the worker. The
  specification names our case: a program that may not reach a collector.
- **`gen_ai.*` naming** (Sentry, OpenTelemetry): `invoke_agent <agent>` around `chat <model>` and `execute_tool <tool>`,
  with `gen_ai.tool.call.arguments` / `.result` and `gen_ai.input.messages` / `.output.messages`. An agent's span may
  repeat its children's data, so tokens are summed over model calls only.
- **Prompts and tool calls as text to read**, not as attributes (motel's chat view), and the time axis over the bars.
- **Logs on their span** (motel): Effect already records `Effect.log` as span events, shown with their offset.

## Left for later

- Following a trace across runs: motel's span search, its slowest / errors sort, and a list of all AI calls.
- Collapsing and filtering spans, and zooming the axis, for traces of hundreds of spans.
- Token cost per model, as Sentry computes it.
- Retention: motel prunes by age and size. auto keeps spans as long as it keeps a run's logs, which is forever.
- An OTLP/HTTP endpoint on the worker, so an off-the-shelf OpenTelemetry SDK needs no file exporter. It would not reach
  every container (see the network notes in the README), so the file stays the base.
