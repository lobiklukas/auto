/**
 * The `auto` CLI: `bun run src/cli/main.ts`, or the single binary that
 * `mise run cli:build` compiles to `dist/auto`.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Layer, Runtime, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { runCli } from "./cli.ts";

/** Ends the process with `exitCode`; the failure was already printed. */
class CliExit extends Schema.TaggedError<CliExit>()("CliExit", { exitCode: Schema.Int }) {
  readonly [Runtime.errorReported] = false;
  get [Runtime.errorExitCode]() {
    return this.exitCode;
  }
}

const main = runCli.pipe(
  Effect.flatMap((exitCode) =>
    exitCode === 0 ? Effect.void : Effect.fail(new CliExit({ exitCode })),
  ),
  Effect.provide(Layer.mergeAll(BunServices.layer, FetchHttpClient.layer)),
);

BunRuntime.runMain(main);
