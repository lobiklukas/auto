/**
 * A fake kubectl that records every command and what it read on stdin (a
 * stream is drained, as the real CLI would). Short commands answer from
 * `answer` (empty output by default); streamed commands (`exec` of a step)
 * play `stream`'s lines, or hang until their scope closes. Nothing here
 * reaches a cluster.
 */
import { Effect, Layer, Ref, Stream } from "effect";
import { type OutputLine, type RunningProcess, RuntimeError } from "../runtime/contract.ts";
import { Kubectl, type KubectlInput } from "./cli.ts";

export type KubectlCall = {
  readonly args: ReadonlyArray<string>;
  /** What the command read on stdin; null when it had none. */
  readonly stdin: Uint8Array | null;
};

export type KubectlStreamReply =
  | { readonly _tag: "Exit"; readonly lines: ReadonlyArray<OutputLine>; readonly exitCode: number }
  | { readonly _tag: "Hang" };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A recorded stdin as text. */
export const stdinText = (call: KubectlCall): string =>
  call.stdin === null ? "" : decoder.decode(call.stdin);

const drain = (input: KubectlInput | undefined): Effect.Effect<Uint8Array | null> => {
  if (input === undefined) return Effect.succeed(null);
  if (input instanceof Uint8Array) return Effect.succeed(input);
  return Stream.mkUint8Array(input).pipe(Effect.orDie);
};

export const fakeKubectl = (
  options: {
    readonly answer?: (
      call: KubectlCall,
    ) => Effect.Effect<Uint8Array | string, RuntimeError> | undefined;
    readonly stream?: (args: ReadonlyArray<string>) => KubectlStreamReply;
    readonly installed?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<ReadonlyArray<KubectlCall>>([]);

    const layer = Layer.succeed(
      Kubectl,
      Kubectl.of({
        installed: Effect.succeed(options.installed ?? true),
        run: (args, runOptions) =>
          Effect.gen(function* () {
            const call: KubectlCall = { args, stdin: yield* drain(runOptions?.stdin) };
            yield* Ref.update(calls, (all) => [...all, call]);
            const answer = yield* options.answer?.(call) ?? Effect.succeed("");
            return typeof answer === "string" ? encoder.encode(answer) : answer;
          }),
        start: (args) =>
          Effect.gen(function* () {
            yield* Ref.update(calls, (all) => [...all, { args, stdin: null }]);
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

/** A kubectl that is not there: the default for tests that run no sandbox. */
export const idleKubectl = Layer.succeed(
  Kubectl,
  Kubectl.of({
    installed: Effect.succeed(false),
    run: () => Effect.fail(new RuntimeError({ message: "no kubectl in this test" })),
    start: () => Effect.fail(new RuntimeError({ message: "no kubectl in this test" })),
  }),
);
