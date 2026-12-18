import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import { jsonFlagValue } from "./output.ts";

describe("output", () => {
  it("jsonFlagValue reads --json as the parser reads a boolean flag", () => {
    const cases: ReadonlyArray<readonly [ReadonlyArray<string>, Option.Option<boolean>]> = [
      [["runs", "list"], Option.none()],
      [["runs", "list", "--json"], Option.some(true)],
      [["--json", "runs", "list"], Option.some(true)],
      [["runs", "list", "--json", "false"], Option.some(false)],
      [["runs", "list", "--json", "yes"], Option.some(true)],
      [["runs", "list", "--json=true"], Option.some(true)],
      [["runs", "list", "--json=0"], Option.some(false)],
      [["runs", "list", "--json=maybe"], Option.none()],
      [["runs", "list", "--no-json"], Option.some(false)],
      [["--json", "runs", "list", "--no-json"], Option.some(false)],
      [["run", ".", "--", "--json"], Option.none()],
    ];
    for (const [args, expected] of cases) {
      assert.deepStrictEqual(jsonFlagValue(args), expected, args.join(" "));
    }
  });
});
