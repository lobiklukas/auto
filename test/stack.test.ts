import * as Test from "@alchemy.run/test/Vitest";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Command from "alchemy/Command";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { expect } from "vitest";
import Stack from "../alchemy.run.ts";
import { Automation } from "../src/domain/Automation.ts";
import { Run } from "../src/domain/Run.ts";

const { test, deploy, destroy, beforeAll, afterAll } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Command.providers()),
  state: Alchemy.localState(),
  dev: true,
});

const stackOutputs = beforeAll(deploy(Stack), 180_000);

afterAll.skipIf(process.env.NO_DESTROY === "1")(destroy(Stack), 180_000);

const ErrorBody = Schema.Struct({ error: Schema.String });

const baseUrl = Effect.gen(function* () {
  const outputs = yield* stackOutputs;
  const url = outputs.url;
  if (url === undefined) return yield* Effect.die(new Error("stack did not expose a Web URL"));
  return url.replace(/\/$/, "");
});

const postJson = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const rawPost = (body: string): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body,
});

const requestJson = <S extends Schema.ConstraintDecoder<unknown>>(
  url: string,
  init: RequestInit,
  schema: S,
) =>
  Effect.gen(function* () {
    const response = yield* Effect.promise(() => fetch(url, init));
    const body: unknown = yield* Effect.promise(() => response.json());
    return { status: response.status, body: Schema.decodeUnknownSync(schema)(body) };
  });

test(
  "the deployed dev stack creates an automation and runs examples/hello-auto",
  Effect.gen(function* () {
    const base = yield* baseUrl;

    const created = yield* requestJson(
      `${base}/api/automations`,
      postJson({
        name: "hello",
        repo: "examples/hello-auto",
        autoDir: ".auto",
        env: [{ key: "GREETING", value: "hola" }],
      }),
      Automation,
    );
    expect(created.status).toBe(201);
    const automation = created.body;
    expect(automation.name).toBe("hello");

    const triggered = yield* requestJson(
      `${base}/hooks/${automation.id}`,
      postJson({ name: "auto" }),
      Run,
    );
    expect(triggered.status).toBe(200);
    const run = triggered.body;
    expect(run.status).toBe("succeeded");
    expect(run.exitCode).toBe(0);
    expect(run.error).toBeNull();
    expect(run.stdout).toContain("hola, auto!");
    expect(run.stdout).toContain(`run=${run.id}`);

    const listed = yield* requestJson(
      `${base}/api/runs?automationId=${automation.id}`,
      { method: "GET" },
      Schema.Array(Run),
    );
    expect(listed.status).toBe(200);
    expect(listed.body.some((entry) => entry.id === run.id)).toBe(true);

    const fetched = yield* requestJson(`${base}/api/runs/${run.id}`, { method: "GET" }, Run);
    expect(fetched.status).toBe(200);
    expect(fetched.body).toEqual(run);

    const missingHook = yield* requestJson(
      `${base}/hooks/aut_${"0".repeat(26)}`,
      postJson({ name: "auto" }),
      ErrorBody,
    );
    expect(missingHook.status).toBe(404);

    const invalidJson = yield* requestJson(
      `${base}/api/automations`,
      rawPost("{not-json"),
      ErrorBody,
    );
    expect(invalidJson.status).toBe(400);
  }),
);
