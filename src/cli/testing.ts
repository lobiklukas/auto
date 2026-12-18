/**
 * Runs the CLI in the test process: arguments, stdin and the env are given,
 * stdout and stderr are captured, and the API is the real portable routes
 * over memory stores, reached through an in-process `HttpClient`.
 */
import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, FileSystem, Layer, Schema, Sink, Stdio, Stream } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { testCore } from "../core/testing.ts";
import { apiAuthLayer, inProcessApi } from "../http/testing.ts";
import { runCli } from "./cli.ts";

export const TEST_SERVER_URL = "http://auto.test";

/**
 * An `HttpClient` that answers requests to `TEST_SERVER_URL` with the portable
 * routes over the core services in context; any other host is unreachable.
 */
const inProcessHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const fetch = yield* inProcessApi;
    return HttpClient.make((request, url, signal) => {
      const unreachable = (cause: unknown) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause }),
        });
      if (url.origin !== TEST_SERVER_URL) {
        return Effect.fail(unreachable(`no server at ${url.origin}`));
      }
      return HttpClientRequest.toWeb(request, { signal }).pipe(
        Effect.orDie,
        Effect.flatMap((web) => Effect.tryPromise({ try: () => fetch(web), catch: unreachable })),
        Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
      );
    });
  }),
);

/** The core over memory, its API in process, and Node's platform services. */
export const cliTestLayer = (tokens: { readonly admin?: string } = {}) =>
  Layer.mergeAll(inProcessHttpClient, NodeServices.layer).pipe(
    Layer.provideMerge(Layer.mergeAll(testCore(), apiAuthLayer(tokens))),
  );

/** A temporary directory, removed with the test's scope. */
export const tempDirectory = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.makeTempDirectoryScoped({ prefix });
  });

export type CliResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

/** A sink per write, all into `into`; one decoder, so a character split across writes stays whole. */
const collect = (into: Array<string>) => {
  const decoder = new TextDecoder();
  return () =>
    Sink.forEach((chunk: string | Uint8Array) =>
      Effect.sync(() => {
        into.push(typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }));
      }),
    );
};

/**
 * `auto <args>` with `env` as its whole config environment (`AUTO_URL` is the
 * in-process server unless given), `stdin` piped in, and stdout a terminal
 * only when `tty` is set. A local run's workflow still starts from
 * this process's env (`localSettings` reads it at the edge), as it would
 * from the shell's.
 */
export const runAuto = (
  args: ReadonlyArray<string>,
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly stdin?: string;
    readonly tty?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const stdout: Array<string> = [];
    const stderr: Array<string> = [];
    const stdio = Stdio.layerTest({
      args: Effect.succeed(args),
      stdout: collect(stdout),
      stderr: collect(stderr),
      stdin:
        options.stdin === undefined
          ? Stream.empty
          : Stream.make(new TextEncoder().encode(options.stdin)),
      stdoutIsTerminal: Effect.succeed(options.tty ?? false),
    });
    const env = { AUTO_URL: TEST_SERVER_URL, ...options.env };
    const exitCode = yield* runCli.pipe(
      Effect.provide(Layer.merge(stdio, ConfigProvider.layer(ConfigProvider.fromEnvRecord(env)))),
    );
    const result: CliResult = { exitCode, stdout: stdout.join(""), stderr: stderr.join("") };
    return result;
  });

export const ErrorOutput = Schema.Struct({ error: Schema.String, code: Schema.String });

/** The JSON document on stdout (or stderr), decoded with `schema`; throws with the output when it does not decode. */
export const jsonOf = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  result: CliResult,
  stream: "stdout" | "stderr" = "stdout",
): S["Type"] => {
  const decoded = Schema.decodeUnknownResult(Schema.fromJsonString(schema))(result[stream]);
  if (decoded._tag === "Success") return decoded.success;
  throw new Error(
    `exit ${result.exitCode}; ${stream} did not decode: ${decoded.failure.message}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
  );
};

/** Each JSON line on stdout, decoded with `schema`. */
export const jsonLinesOf = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  result: CliResult,
): ReadonlyArray<S["Type"]> =>
  result.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => jsonOf(schema, { ...result, stdout: line }));
