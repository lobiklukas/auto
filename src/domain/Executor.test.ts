import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { FinishRequest } from "./Executor.ts";

const lease = { workerId: "w1", attempt: 1 };

describe("FinishRequest", () => {
  it("decodes a finish from an older worker without result as null", () => {
    const decoded = Schema.decodeUnknownSync(FinishRequest)({
      ...lease,
      status: "succeeded",
      exitCode: 0,
      error: null,
    });
    expect(decoded.result).toBeNull();
  });

  it("keeps the result when the worker sends one", () => {
    const decoded = Schema.decodeUnknownSync(FinishRequest)({
      ...lease,
      status: "succeeded",
      exitCode: 0,
      error: null,
      result: { ok: true, nested: [1, "two"] },
    });
    expect(decoded.result).toEqual({ ok: true, nested: [1, "two"] });
  });
});
