/**
 * An Effect workflow: `runWorkflow()` supplies the run context as the
 * `WorkflowContext` service and writes the returned value to
 * `$AUTO_STATE_DIR/result.json`; `stepEffect()` checkpoints a step under
 * `$AUTO_STATE_DIR/steps/` and wraps it in an `auto.step.<name>` span. Set the
 * standard `OTEL_*` variables (e.g. `OTEL_EXPORTER_OTLP_ENDPOINT` and
 * `OTEL_TRACES_EXPORTER=otlp`) to see the spans and metrics in a collector.
 */
import { Effect, Metric, Schema } from "effect";
import { runWorkflow, stepEffect, WorkflowContext } from "@auto/sdk";

const Greeting = Schema.Struct({
  greeting: Schema.String,
  who: Schema.String,
});

const greetings = Metric.counter("auto_example_greetings_total", {
  description: "Greetings composed by the effect-auto example",
});

const whoOf = (event: unknown): string =>
  typeof event === "object" && event !== null && "name" in event && typeof event.name === "string"
    ? event.name
    : "world";

const compose = Effect.gen(function* () {
  const context = yield* WorkflowContext;
  const greeting = process.env.GREETING ?? "hello";
  const greeted = yield* stepEffect(
    "greet",
    Greeting,
    Effect.gen(function* () {
      const who = whoOf(context.event);
      yield* Metric.update(greetings, 1);
      yield* Effect.log(`composing ${greeting}, ${who}!`);
      return { greeting, who };
    }).pipe(Effect.withSpan("effect-auto.compose")),
  );
  yield* Effect.log(`${greeted.greeting}, ${greeted.who}!`);
  return {
    greeting: `${greeted.greeting}, ${greeted.who}!`,
    runId: context.runId,
    attempt: context.attempt,
  };
});

await runWorkflow(compose);
