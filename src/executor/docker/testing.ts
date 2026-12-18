/**
 * A fake docker CLI that records every command. Short commands answer from
 * `answer` (empty output by default); `docker run --env-file` also records
 * the env file as it is at that moment; streamed commands (`exec`, `build`)
 * play `stream`'s lines, or hang until their scope closes.
 */
import { Effect, FileSystem, Layer, Ref, Stream } from "effect";
import { type OutputLine, type RunningProcess, RuntimeError } from "../runtime/contract.ts";
import { DockerCli } from "./cli.ts";

export type EnvFileSeen = {
  readonly path: string;
  readonly contents: string;
  readonly mode: number;
};

export type DockerCall = {
  readonly args: ReadonlyArray<string>;
  readonly envFile: EnvFileSeen | null;
};

export type StreamReply =
  | { readonly _tag: "Exit"; readonly lines: ReadonlyArray<OutputLine>; readonly exitCode: number }
  | { readonly _tag: "Hang" };

/** `undefined` from `answer` means the default: success with no output. */
export const fakeDockerCli = (
  options: {
    readonly answer?: (
      args: ReadonlyArray<string>,
    ) => Effect.Effect<string, RuntimeError> | undefined;
    readonly stream?: (args: ReadonlyArray<string>) => StreamReply;
    readonly installed?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const calls = yield* Ref.make<ReadonlyArray<DockerCall>>([]);

    const envFileOf = (args: ReadonlyArray<string>) => {
      const at = args.indexOf("--env-file");
      const path = at < 0 ? undefined : args[at + 1];
      if (path === undefined) return Effect.succeed(null);
      return Effect.all({
        contents: fs.readFileString(path),
        mode: fs.stat(path).pipe(Effect.map((info) => info.mode & 0o777)),
      }).pipe(
        Effect.map((seen): EnvFileSeen => ({ path, ...seen })),
        Effect.orDie,
      );
    };

    const record = (args: ReadonlyArray<string>) =>
      Effect.flatMap(envFileOf(args), (envFile) =>
        Ref.update(calls, (all) => [...all, { args, envFile }]),
      );

    const layer = Layer.succeed(
      DockerCli,
      DockerCli.of({
        installed: Effect.succeed(options.installed ?? true),
        run: (args) =>
          record(args).pipe(Effect.andThen(options.answer?.(args) ?? Effect.succeed(""))),
        start: (args) =>
          Effect.gen(function* () {
            yield* record(args);
            const reply = options.stream?.(args) ?? { _tag: "Exit", lines: [], exitCode: 0 };
            const running: RunningProcess =
              reply._tag === "Hang"
                ? { output: Stream.never, exitCode: Effect.never }
                : {
                    output: Stream.fromIterable(reply.lines),
                    exitCode: Effect.succeed(reply.exitCode),
                  };
            return running;
          }),
      }),
    );
    return { layer, calls: Ref.get(calls) };
  });

/** A failed docker command, as the real CLI reports it. */
export const dockerFailure = (message: string) => Effect.fail(new RuntimeError({ message }));
