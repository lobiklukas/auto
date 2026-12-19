import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { StepError, step } from "./steps.ts";

const Triage = Schema.Struct({ app: Schema.String, testFile: Schema.String });

/** A scratch state dir, removed when `use` settles. */
const withStateDir = async <A>(use: (stateDir: string) => Promise<A>): Promise<A> => {
  const stateDir = await mkdtemp(join(tmpdir(), "auto-steps-"));
  try {
    return await use(stateDir);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
};

const stepFile = (stateDir: string, name: string) => join(stateDir, "steps", `${name}.json`);

const stepEntries = async (stateDir: string): Promise<ReadonlyArray<string>> => {
  try {
    return await readdir(join(stateDir, "steps"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
};

/** The `StepError` message a call rejects with; fails when it does not throw one. */
const failureOf = async (call: Promise<unknown>): Promise<string> => {
  try {
    await call;
  } catch (error) {
    expect(error).toBeInstanceOf(StepError);
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected step() to fail");
};

/** Calls `step` with untyped arguments, as a plain-JS caller could. */
const callStep = (args: ReadonlyArray<unknown>): Promise<unknown> =>
  Promise.resolve(Reflect.apply(step, undefined, args));

describe("step", () => {
  it("runs the function once, saves the result under steps/<name>.json and reuses it", () =>
    withStateDir(async (stateDir) => {
      let calls = 0;
      const triage = async () => {
        calls += 1;
        return { app: "api", testFile: "api.test.ts" };
      };
      const options = { stateDir };

      const first = await step("triage", triage, options);
      const second = await step("triage", triage, options);

      expect(first).toEqual({ app: "api", testFile: "api.test.ts" });
      expect(second).toEqual(first);
      expect(calls).toBe(1);
      expect(JSON.parse(await readFile(stepFile(stateDir, "triage"), "utf8"))).toEqual(first);
      expect(await stepEntries(stateDir)).toEqual(["triage.json"]);
    }));

  it("returns the saved result on a resumed attempt instead of calling the new function", () =>
    withStateDir(async (stateDir) => {
      const options = { stateDir };
      expect(await step("triage", () => ({ version: 1 }), options)).toEqual({ version: 1 });

      let resumedCalls = 0;
      const resumed = await step(
        "triage",
        () => {
          resumedCalls += 1;
          return { version: 2 };
        },
        options,
      );

      expect(resumed).toEqual({ version: 1 });
      expect(resumedCalls).toBe(0);
    }));

  it("decodes the cached value with the schema overload", () =>
    withStateDir(async (stateDir) => {
      const options = { stateDir };
      const first = await step(
        "triage",
        Triage,
        async () => ({ app: "api", testFile: "api.test.ts" }),
        options,
      );
      const cached = await step(
        "triage",
        Triage,
        async () => ({ app: "web", testFile: "web.ts" }),
        {
          stateDir,
        },
      );
      const app: string = cached.app;
      expect([first.app, app, cached.testFile]).toEqual(["api", "api", "api.test.ts"]);
    }));

  it("returns the schema's decoded value identically on the first call and a resume", () =>
    withStateDir(async (stateDir) => {
      const Note = Schema.Struct({ app: Schema.String, note: Schema.optional(Schema.String) });
      const options = { stateDir };
      let calls = 0;
      const run = async () => {
        calls += 1;
        return { app: "api", note: undefined, extra: "dropped" };
      };

      const first = await step("triage", Note, run, options);
      const second = await step("triage", Note, run, options);

      expect(first).toStrictEqual({ app: "api", note: undefined });
      expect(second).toStrictEqual(first);
      expect(calls).toBe(1);
      expect(JSON.parse(await readFile(stepFile(stateDir, "triage"), "utf8"))).toStrictEqual({
        app: "api",
        note: null,
      });
    }));

  it("decodes a saved file through a schema with a decoding default without rerunning", () =>
    withStateDir(async (stateDir) => {
      const Defaulted = Schema.Struct({
        app: Schema.String,
        retries: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
      });
      const file = stepFile(stateDir, "triage");
      await mkdir(join(stateDir, "steps"), { recursive: true });
      await writeFile(file, JSON.stringify({ app: "api" }), "utf8");

      let calls = 0;
      const value = await step(
        "triage",
        Defaulted,
        () => {
          calls += 1;
          return { app: "api", retries: 1 };
        },
        { stateDir },
      );

      expect(value).toStrictEqual({ app: "api", retries: 3 });
      expect(calls).toBe(0);
    }));

  it("round-trips a NumberFromString schema across a resume", () =>
    withStateDir(async (stateDir) => {
      const Count = Schema.Struct({ n: Schema.NumberFromString });
      const options = { stateDir };

      const first = await step("count", Count, () => ({ n: 42 }), options);
      const second = await step("count", Count, () => ({ n: 7 }), options);

      expect(first).toEqual({ n: 42 });
      expect(second).toEqual({ n: 42 });
      expect(typeof second.n).toBe("number");
      expect(JSON.parse(await readFile(stepFile(stateDir, "count"), "utf8"))).toEqual({ n: "42" });
    }));

  it("round-trips a DateFromMillis schema across a resume", () =>
    withStateDir(async (stateDir) => {
      const RunAt = Schema.Struct({ at: Schema.DateFromMillis });
      const at = new Date("2020-01-02T03:04:05.000Z");
      const options = { stateDir };

      const first = await step("when", RunAt, () => ({ at }), options);
      const second = await step("when", RunAt, () => ({ at: new Date(0) }), options);

      expect(first.at).toBeInstanceOf(Date);
      expect(second.at).toBeInstanceOf(Date);
      expect(second.at.getTime()).toBe(at.getTime());
      expect(JSON.parse(await readFile(stepFile(stateDir, "when"), "utf8"))).toEqual({
        at: at.getTime(),
      });
    }));

  it("throws a StepError naming the step and file when the saved value does not match the schema", () =>
    withStateDir(async (stateDir) => {
      const file = stepFile(stateDir, "triage");
      await mkdir(join(stateDir, "steps"), { recursive: true });
      await writeFile(file, JSON.stringify({ app: 1, testFile: "api.test.ts" }), "utf8");

      let calls = 0;
      const message = await failureOf(
        step(
          "triage",
          Triage,
          () => {
            calls += 1;
            return { app: "api", testFile: "api.test.ts" };
          },
          { stateDir },
        ),
      );

      expect(message).toContain("triage");
      expect(message).toContain(file);
      expect(message).toContain("saved value");
      expect(calls).toBe(0);
    }));

  it("throws a StepError naming the step and file when the saved file is not JSON, and recovers once it is removed", () =>
    withStateDir(async (stateDir) => {
      const file = stepFile(stateDir, "triage");
      await mkdir(join(stateDir, "steps"), { recursive: true });
      await writeFile(file, "{not json", "utf8");

      const message = await failureOf(step("triage", () => ({ app: "api" }), { stateDir }));

      expect(message).toContain("triage");
      expect(message).toContain(file);

      await rm(file);
      expect(await step("triage", () => ({ app: "api" }), { stateDir })).toEqual({ app: "api" });
    }));

  it("stores every JSON value shape as it is", () =>
    withStateDir(async (stateDir) => {
      const values = [
        { app: "api", testFile: "api.test.ts" },
        ["a", 1, null],
        "text",
        42,
        null,
        false,
      ] as const;
      for (const [index, value] of values.entries()) {
        const name = `shape-${index}`;
        expect(await step(name, () => value, { stateDir })).toEqual(value);
        expect(await step(name, () => "not the saved value", { stateDir })).toEqual(value);
      }
    }));

  it("rejects invalid step names and writes nothing", () =>
    withStateDir(async (stateDir) => {
      const bad = ["", " ", "a b", "a/b", "a\\b", "..", ".hidden", "-dash", "a".repeat(121)];
      for (const name of bad) {
        const message = await failureOf(step(name, () => "value", { stateDir }));
        expect(message).toContain("invalid step name");
      }
      expect(await stepEntries(stateDir)).toEqual([]);

      expect(await step("a".repeat(120), () => "value", { stateDir })).toBe("value");
      expect(await step("A.b_c-1", () => "value", { stateDir })).toBe("value");
    }));

  it("rejects malformed calls without silently treating an argument as options", () =>
    withStateDir(async (stateDir) => {
      const options = { stateDir };
      expect(await failureOf(callStep(["triage", Triage]))).toContain(
        "missing the function to run",
      );
      expect(await failureOf(callStep(["triage", Triage, options]))).toContain(
        "missing the function to run",
      );
      expect(
        await failureOf(callStep(["triage", () => "value", () => "other", options])),
      ).toContain("schema must come before the function");
      expect(await failureOf(callStep(["triage", () => "value", null]))).toContain(
        "options must be an object",
      );
      expect(await failureOf(callStep(["triage", Triage, () => "value", null]))).toContain(
        "options must be an object",
      );
      expect(await failureOf(callStep(["triage", "not a function", options]))).toContain(
        "missing the function to run",
      );
      expect(await stepEntries(stateDir)).toEqual([]);
    }));

  it("resolves the state dir from stateDir, then env, and refuses a missing or blank one", () =>
    withStateDir(async (fromStateDir) =>
      withStateDir(async (fromEnv) => {
        expect(await step("triage", () => "sd", { stateDir: fromStateDir })).toBe("sd");
        expect(await step("triage", () => "sd", { stateDir: fromStateDir, env: {} })).toBe("sd");
        expect(
          await step("triage", () => "sd", {
            stateDir: fromStateDir,
            env: { AUTO_STATE_DIR: fromEnv },
          }),
        ).toBe("sd");
        expect(await readdir(join(fromStateDir, "steps"))).toEqual(["triage.json"]);

        expect(await step("triage", () => "env", { env: { AUTO_STATE_DIR: fromEnv } })).toBe("env");
        expect(await readdir(join(fromEnv, "steps"))).toEqual(["triage.json"]);

        for (const env of [{}, { AUTO_STATE_DIR: "" }, { AUTO_STATE_DIR: "   " }]) {
          const message = await failureOf(step("triage", () => "value", { env }));
          expect(message).toContain("AUTO_STATE_DIR");
          expect(message).toContain("stateDir");
        }
        expect(await failureOf(step("triage", () => "value", { env: {} }))).toContain("not set");
        expect(
          await failureOf(step("triage", () => "value", { env: { AUTO_STATE_DIR: "  " } })),
        ).toContain("blank");
        for (const stateDir of ["", "  "]) {
          expect(await failureOf(step("triage", () => "value", { stateDir }))).toContain("blank");
        }
      }),
    ));

  it("keeps the env option isolated from process.env", () =>
    withStateDir(async (fromEnv) =>
      withStateDir(async (fromProcess) => {
        // Vitest runs the tests of one file one at a time, so this temporary process.env
        // mutation cannot race another test here.
        const previous = process.env.AUTO_STATE_DIR;
        process.env.AUTO_STATE_DIR = fromProcess;
        try {
          const message = await failureOf(step("triage", () => "value", { env: {} }));
          expect(message).toContain("AUTO_STATE_DIR");

          expect(await step("triage", () => "from-env", { env: { AUTO_STATE_DIR: fromEnv } })).toBe(
            "from-env",
          );
          expect(await stepEntries(fromProcess)).toEqual([]);
          expect(await stepEntries(fromEnv)).toEqual(["triage.json"]);

          expect(await step("triage", () => "from-process")).toBe("from-process");
          expect(await stepEntries(fromProcess)).toEqual(["triage.json"]);
        } finally {
          if (previous === undefined) delete process.env.AUTO_STATE_DIR;
          else process.env.AUTO_STATE_DIR = previous;
        }
      }),
    ));

  it("throws a StepError and writes nothing when the result is not JSON-serialisable", () =>
    withStateDir(async (stateDir) => {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const results: ReadonlyArray<() => unknown> = [
        () => undefined,
        () => ({ a: undefined }),
        () => 1n,
        () => circular,
        () => Number.NaN,
        () => Number.POSITIVE_INFINITY,
        () => new Date(0),
        () => () => undefined,
      ];

      for (const [index, result] of results.entries()) {
        const message = await failureOf(step(`bad-${index}`, result, { stateDir }));
        expect(message).toContain("not JSON-serialisable");
      }
      expect(await stepEntries(stateDir)).toEqual([]);

      const mismatch = await failureOf(
        callStep(["triage", Triage, () => ({ app: 1, testFile: "api.test.ts" }), { stateDir }]),
      );
      expect(mismatch).toContain("not JSON-serialisable");
      expect(await stepEntries(stateDir)).toEqual([]);
    }));

  it("propagates an error from the function and leaves nothing written", () =>
    withStateDir(async (stateDir) => {
      const boom = new Error("boom");

      await expect(
        step(
          "triage",
          () => {
            throw boom;
          },
          { stateDir },
        ),
      ).rejects.toBe(boom);
      await expect(
        step(
          "triage",
          async () => {
            throw boom;
          },
          { stateDir },
        ),
      ).rejects.toBe(boom);
      expect(await stepEntries(stateDir)).toEqual([]);
    }));

  it("wraps a file-system failure in a StepError naming the step and path", () =>
    withStateDir(async (stateDir) => {
      await writeFile(join(stateDir, "steps"), "not a directory", "utf8");

      const message = await failureOf(step("triage", () => "value", { stateDir }));

      expect(message).toContain("triage");
      expect(message).toContain(stepFile(stateDir, "triage"));
      expect(message).toContain("could not");
      expect(await readdir(stateDir)).toEqual(["steps"]);
    }));

  it("runs the function once for two concurrent calls with the same name", () =>
    withStateDir(async (stateDir) => {
      let calls = 0;
      const run = async () => {
        calls += 1;
        return { app: "api" };
      };

      const [first, second] = await Promise.all([
        step("triage", run, { stateDir }),
        step("triage", run, { stateDir }),
      ]);

      expect(first).toEqual({ app: "api" });
      expect(second).toEqual(first);
      expect(calls).toBe(1);
      expect(await stepEntries(stateDir)).toEqual(["triage.json"]);
    }));

  it("keeps independent names and state dirs apart", () =>
    withStateDir(async (firstDir) =>
      withStateDir(async (secondDir) => {
        expect(await step("triage", () => "first-a", { stateDir: firstDir })).toBe("first-a");
        expect(await step("deploy", () => "first-b", { stateDir: firstDir })).toBe("first-b");
        expect(await step("triage", () => "second-a", { stateDir: secondDir })).toBe("second-a");

        expect(await step("triage", () => "other", { stateDir: firstDir })).toBe("first-a");
        expect(await step("deploy", () => "other", { stateDir: firstDir })).toBe("first-b");
        expect(await step("triage", () => "other", { stateDir: secondDir })).toBe("second-a");
      }),
    ));

  it("returns the saved JSON as unknown without a schema", () =>
    withStateDir(async (stateDir) => {
      const saved = { app: "api", testFile: "api.test.ts", extra: [1, 2] };
      expect(await step("triage", () => saved, { stateDir })).toEqual(saved);
      const cached: unknown = await step("triage", () => ({ other: true }), { stateDir });
      expect(cached).toEqual(saved);
    }));
});
