import * as Test from "@alchemy.run/test/Vitest";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Command from "alchemy/Command";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { expect } from "vitest";
import Stack from "../alchemy.run.ts";
import { Automation } from "../src/domain/Automation.ts";
import { HookResponse } from "../src/domain/Delivery.ts";
import { isFinished, Run, RunLogPage } from "../src/domain/Run.ts";
import { apiPaths } from "../src/routes.ts";

const { test, deploy, destroy, beforeAll, afterAll } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Command.providers()),
  state: Alchemy.localState(),
  dev: true,
});

const stackOutputs = beforeAll(deploy(Stack), 180_000);

afterAll.skipIf(process.env.NO_DESTROY === "1")(destroy(Stack), 180_000);

const ErrorBody = Schema.Struct({ error: Schema.String, code: Schema.String });

const baseUrl = Effect.gen(function* () {
  const outputs = yield* stackOutputs;
  const url = outputs.url;
  if (url === undefined) return yield* Effect.die(new Error("stack did not expose a Web URL"));
  return url.replace(/\/$/, "");
});

/** No single request to the stack takes longer than this. */
const REQUEST_TIMEOUT = "15 seconds";

const get = (url: string) => HttpClientRequest.get(url);

const post = (url: string, body: string) =>
  HttpClientRequest.post(url).pipe(HttpClientRequest.bodyText(body, "application/json"));

const postJson = (url: string, body: unknown) => post(url, JSON.stringify(body));

/** Sends `request` and decodes its JSON body with `schema`, whatever the status. */
const requestJson = <S extends Schema.ConstraintDecoder<unknown>>(
  request: HttpClientRequest.HttpClientRequest,
  schema: S,
) =>
  Effect.gen(function* () {
    const response = yield* (yield* HttpClient.HttpClient).execute(request);
    const text = yield* response.text;
    const unexpected = (detail: string) =>
      new Error(`${request.url} answered ${response.status} ${text}: ${detail}`);
    const body: S["Type"] = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
      text,
    ).pipe(Effect.mapError((issue) => unexpected(issue.message)));
    return { status: response.status, body };
  }).pipe(Effect.timeout(REQUEST_TIMEOUT), Effect.provide(FetchHttpClient.layer));

const RUN_FINISH_TIMEOUT_MS = 60_000;

test(
  "the dev stack queues a hook, the executor runs examples/hello-auto, and its logs are readable",
  Effect.gen(function* () {
    const base = yield* baseUrl;

    const created = yield* requestJson(
      postJson(`${base}${apiPaths.automations()}`, {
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
      postJson(`${base}${apiPaths.hook(automation.id)}`, { name: "auto" }),
      HookResponse,
    );
    expect(triggered.status).toBe(202);
    expect(triggered.body.delivery.status).toBe("accepted");
    const queued = triggered.body.run;
    if (queued === null) return yield* Effect.die(new Error("an http hook must queue a run"));
    expect(queued.status).toBe("queued");
    expect(triggered.body.delivery.runId).toBe(queued.id);

    const run = yield* requestJson(get(`${base}${apiPaths.run(queued.id)}`), Run).pipe(
      Effect.map((response) => response.body),
      Effect.repeat({
        schedule: Schedule.spaced("250 millis"),
        until: (current) => isFinished(current.status),
      }),
      Effect.timeout(RUN_FINISH_TIMEOUT_MS),
    );
    expect(run.status).toBe("succeeded");
    expect(run.exitCode).toBe(0);
    expect(run.error).toBeNull();
    expect(run.attempt).toBe(1);

    const logs = yield* requestJson(get(`${base}${apiPaths.runLogs(run.id)}`), RunLogPage);
    expect(logs.status).toBe(200);
    expect(logs.body.done).toBe(true);
    const stdout = logs.body.chunks
      .filter((chunk) => chunk.stream === "stdout")
      .map((chunk) => chunk.text)
      .join("");
    expect(stdout).toContain("hola, auto!");
    expect(stdout).toContain(`run=${run.id}`);

    const listed = yield* requestJson(
      get(`${base}${apiPaths.runs({ automationId: automation.id })}`),
      Schema.Array(Run),
    );
    expect(listed.status).toBe(200);
    expect(listed.body.map((entry) => entry.id)).toContain(run.id);

    const missingHook = yield* requestJson(
      postJson(`${base}${apiPaths.hook(`aut_${"0".repeat(26)}`)}`, { name: "auto" }),
      ErrorBody,
    );
    expect(missingHook.status).toBe(404);

    const invalidJson = yield* requestJson(
      post(`${base}${apiPaths.automations()}`, "{not-json"),
      ErrorBody,
    );
    expect(invalidJson.status).toBe(400);
  }),
);
