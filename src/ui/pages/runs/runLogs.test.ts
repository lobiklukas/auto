import { assert, describe, it } from "@effect/vitest";
import { testLogChunk } from "../../../domain/testing.ts";
import { lastErrorOutput } from "./runLogs.ts";

describe("lastErrorOutput", () => {
  it("keeps stderr's lines, without the blank ones and stdout's", () => {
    const logs = [
      testLogChunk(1, "checking\n"),
      testLogChunk(2, "TypeError: boom\n    at run (a.ts:1:2)\n\n", "stderr"),
      testLogChunk(3, "done\n"),
    ];
    assert.strictEqual(lastErrorOutput(logs), "TypeError: boom\n    at run (a.ts:1:2)");
  });

  it("keeps the last 16 lines", () => {
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`);
    const shown = lastErrorOutput([testLogChunk(1, lines.join("\n"), "stderr")]).split("\n");
    assert.strictEqual(shown.length, 16);
    assert.strictEqual(shown[0], "line 25");
    assert.strictEqual(shown.at(-1), "line 40");
  });

  it("is empty when nothing went to stderr", () => {
    assert.strictEqual(lastErrorOutput([testLogChunk(1, "ok\n")]), "");
  });
});
