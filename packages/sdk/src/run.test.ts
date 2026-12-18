import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { RunContextError, runContext } from "./run.ts";

const env = {
  AUTO_RUN_ID: "run_0000000000000000000000000a",
  AUTO_ATTEMPT: "2",
  AUTO_AUTOMATION_ID: "aut_0000000000000000000000000a",
  AUTO_AUTOMATION_NAME: "sentry fix",
  AUTO_WORKDIR: "/srv/auto/state/worktrees/run_0000000000000000000000000a",
  AUTO_AUTO_DIR: ".auto",
  AUTO_RUNTIME: "container",
  AUTO_STATE_DIR: "/srv/auto/state/run_0000000000000000000000000a",
  AUTO_PORT_BASE: "20100",
  AUTO_URL: "http://server:8080",
  AUTO_EVENT: JSON.stringify({ issueId: "42", level: "error" }),
  PATH: "/usr/bin",
};

describe("runContext", () => {
  it("decodes the AUTO_* variables and the event into a typed object", () => {
    expect(runContext({ env })).toEqual({
      runId: "run_0000000000000000000000000a",
      attempt: 2,
      resumed: true,
      automationId: "aut_0000000000000000000000000a",
      automationName: "sentry fix",
      workdir: "/srv/auto/state/worktrees/run_0000000000000000000000000a",
      autoDir: ".auto",
      runtime: "container",
      stateDir: "/srv/auto/state/run_0000000000000000000000000a",
      portBase: 20_100,
      apiUrl: "http://server:8080",
      event: { issueId: "42", level: "error" },
    });
  });

  it("decodes the event with the workflow's schema", () => {
    const SentryEvent = Schema.Struct({
      issueId: Schema.String,
      level: Schema.Literals(["error", "fatal"]),
    });
    const context = runContext({ env: { ...env, AUTO_ATTEMPT: "1" }, event: SentryEvent });
    const level: "error" | "fatal" = context.event.level;
    expect(level).toBe("error");
    expect(context.resumed).toBe(false);
    expect(() => runContext({ env: { ...env, AUTO_EVENT: "{}" }, event: SentryEvent })).toThrow(
      /invalid AUTO_EVENT/,
    );
  });

  it("names what is missing or malformed when the process does not run under auto", () => {
    const { AUTO_STATE_DIR: _, ...withoutStateDir } = env;
    const decode = () => runContext({ env: { ...withoutStateDir, AUTO_ATTEMPT: "zero" } });
    expect(decode).toThrow(RunContextError);
    expect(decode).toThrow(/^invalid run env: /);
    expect(decode).toThrow(/AUTO_STATE_DIR/);
    expect(decode).toThrow(/AUTO_ATTEMPT/);
  });
});
