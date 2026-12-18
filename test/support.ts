/** HTTP helpers for the integration tests that drive a running server. */
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { isFinished, Run } from "../src/domain/Run.ts";

/** No single request to the server takes longer than this. */
const REQUEST_TIMEOUT = "15 seconds";

export const get = (url: string) => HttpClientRequest.get(url);

export const post = (url: string, body: string) =>
  HttpClientRequest.post(url).pipe(HttpClientRequest.bodyText(body, "application/json"));

export const postJson = (url: string, body: unknown) => post(url, JSON.stringify(body));

/** Sends `request` and decodes its JSON body with `schema`, whatever the status. */
export const requestJson = <S extends Schema.ConstraintDecoder<unknown>>(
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

/** Repeats `request` (a run's GET) until the run it answers has finished. */
export const awaitFinishedRun = (request: HttpClientRequest.HttpClientRequest) =>
  requestJson(request, Run).pipe(
    Effect.map((response) => response.body),
    Effect.repeat({
      schedule: Schedule.spaced("250 millis"),
      until: (current) => isFinished(current.status),
    }),
  );
