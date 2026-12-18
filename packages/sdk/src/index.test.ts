import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { AutoConfig } from "./index.ts";

describe("AutoConfig", () => {
  it("accepts cache entries of the form name:/absolute/path, and nothing else", () => {
    const decode = (cache: ReadonlyArray<string>) =>
      Schema.decodeUnknownExit(AutoConfig)({
        runtime: "container",
        image: "oven/bun:1.4.5",
        run: "true",
        cache,
      });
    expect(decode(["yarn:/home/node/.yarn/berry/cache", "bun.v1:/cache"])._tag).toBe("Success");
    for (const bad of ["yarn", "yarn:relative", ":/x", "../x:/x", "a:/x,readonly", "a:/x:/y"]) {
      expect(decode([bad])._tag).toBe("Failure");
    }
  });
});
