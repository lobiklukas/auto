import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { step } from "./steps.ts";
import { trace } from "./trace.ts";

const Line = Schema.fromJsonString(
  Schema.Struct({
    resourceSpans: Schema.Tuple([
      Schema.Struct({
        scopeSpans: Schema.Tuple([
          Schema.Struct({
            spans: Schema.Tuple([
              Schema.Struct({
                name: Schema.String,
                traceId: Schema.String,
                spanId: Schema.String,
                parentSpanId: Schema.optional(Schema.String),
                kind: Schema.Number,
                startTimeUnixNano: Schema.String,
                endTimeUnixNano: Schema.String,
                attributes: Schema.Array(
                  Schema.Struct({ key: Schema.String, value: Schema.Unknown }),
                ),
                events: Schema.Array(Schema.Struct({ name: Schema.String })),
                status: Schema.Struct({
                  code: Schema.Number,
                  message: Schema.optional(Schema.String),
                }),
              }),
            ]),
          }),
        ]),
      }),
    ]),
  }),
);

const spansIn = async (file: string) =>
  (await readFile(file, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => Schema.decodeUnknownSync(Line)(line).resourceSpans[0].scopeSpans[0].spans[0]);

const withDir = async (use: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), "auto-trace-"));
  try {
    await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const isRecord = (span: { readonly name: string }, name: string) => span.name === name;

describe("trace", () => {
  it("nests through awaits and concurrent calls, each line written when its span ends", () =>
    withDir(async (dir) => {
      const file = join(dir, "t.jsonl");
      const env = { AUTO_TRACE_FILE: file };
      const result = await trace("root", { env }, async (root) => {
        await Promise.all(
          ["left", "right"].map((name) =>
            trace(name, { env }, async () => {
              await new Promise((resolve) => setTimeout(resolve, 5));
              await trace(`${name} leaf`, { env, kind: "client" }, () => undefined);
            }),
          ),
        );
        root.setAttributes({ count: 2, skipped: undefined });
        root.addEvent("halfway", { n: 1 });
        expect(await spansIn(file)).toHaveLength(4);
        return "value";
      });
      expect(result).toBe("value");

      const spans = await spansIn(file);
      const byName = (name: string) => {
        const span = spans.find((each) => isRecord(each, name));
        if (span === undefined) throw new Error(`no span ${name}`);
        return span;
      };
      const root = byName("root");
      expect(root.parentSpanId).toBeUndefined();
      expect(root.attributes).toEqual([{ key: "count", value: { intValue: 2 } }]);
      expect(root.events).toEqual([expect.objectContaining({ name: "halfway" })]);
      for (const name of ["left", "right"]) {
        expect(byName(name).parentSpanId).toBe(root.spanId);
        expect(byName(`${name} leaf`).parentSpanId).toBe(byName(name).spanId);
        expect(byName(`${name} leaf`).kind).toBe(3);
      }
      expect(new Set(spans.map((span) => span.traceId)).size).toBe(1);
      const left = byName("left");
      expect(Number(BigInt(left.endTimeUnixNano) - BigInt(left.startTimeUnixNano))).toBeGreaterThan(
        4_000_000,
      );
      expect(
        Math.abs(Number(BigInt(left.startTimeUnixNano) / 1_000_000n) - Date.now()),
      ).toBeLessThan(10_000);
    }));

  it("records a throw as the span's error and throws it on", () =>
    withDir(async (dir) => {
      const file = join(dir, "t.jsonl");
      const failing = trace("fails", { env: { AUTO_TRACE_FILE: file } }, () => {
        throw new TypeError("boom");
      });
      await expect(failing).rejects.toThrow(TypeError);
      expect(await spansIn(file)).toMatchObject([
        { name: "fails", status: { code: 2, message: "boom" }, events: [{ name: "exception" }] },
      ]);
    }));

  it("only runs the function outside auto", async () => {
    expect(
      await trace("untraced", { env: {} }, (span) => {
        span.setAttributes({ a: 1 });
        span.addEvent("b");
        return span.traceId;
      }),
    ).toBe("");
  });

  it("records step(), cached or not, as the parent of what runs in it", () =>
    withDir(async (dir) => {
      const file = join(dir, "t.jsonl");
      const env = { AUTO_TRACE_FILE: file, AUTO_STATE_DIR: dir };
      const run = () => step("triage", () => trace("work", { env }, () => 1), { env });
      expect([await run(), await run()]).toEqual([1, 1]);
      const [work, first, second] = await spansIn(file);
      expect(work?.parentSpanId).toBe(first?.spanId);
      const cachedOf = (span: typeof first) =>
        span?.attributes.find(({ key }) => key === "auto.step.cached")?.value;
      expect([first?.name, cachedOf(first)]).toEqual(["auto.step.triage", { boolValue: false }]);
      expect([second?.name, cachedOf(second)]).toEqual(["auto.step.triage", { boolValue: true }]);
    }));

  for (const runtime of ["node", "bun"]) {
    it(`keeps the spans of a ${runtime} program that exits at once`, () =>
      withDir(async (dir) => {
        const file = join(dir, "t.jsonl");
        const sdk = fileURLToPath(new URL("./index.ts", import.meta.url));
        const program = `
          import { trace } from ${JSON.stringify(sdk)};
          await trace("last words", () => 1);
          process.exit(0);`;
        const args = runtime === "node" ? ["--input-type=module", "-e", program] : ["-e", program];
        await promisify(execFile)(runtime, args, {
          env: { ...process.env, AUTO_TRACE_FILE: file },
          cwd: fileURLToPath(new URL("..", import.meta.url)),
        });
        expect((await spansIn(file)).map((span) => span.name)).toEqual(["last words"]);
      }));
  }
});
