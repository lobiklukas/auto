import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { AutoConfig } from "./index.ts";

const decode = (input: unknown) => Schema.decodeUnknownExit(AutoConfig)(input);

const failureOf = (input: unknown): string => {
  const exit = decode(input);
  return exit._tag === "Failure" ? String(exit.cause) : "";
};

describe("AutoConfig", () => {
  it("accepts cache entries of the form name:/absolute/path, and nothing else", () => {
    const withCache = (cache: ReadonlyArray<string>) =>
      decode({ runtime: "container", image: "oven/bun:1.4.5", run: "true", cache });
    expect(withCache(["yarn:/home/node/.yarn/berry/cache", "bun.v1:/cache"])._tag).toBe("Success");
    for (const bad of ["yarn", "yarn:relative", ":/x", "../x:/x", "a:/x,readonly", "a:/x:/y"]) {
      expect(withCache([bad])._tag).toBe("Failure");
    }
  });

  it("takes exactly one of image or dockerfile for a container run", () => {
    expect(decode({ runtime: "container", run: "true", image: "oven/bun:1.4.5" })._tag).toBe(
      "Success",
    );
    expect(decode({ runtime: "container", run: "true", dockerfile: ".auto/Dockerfile" })._tag).toBe(
      "Success",
    );
    for (const sources of [{}, { image: "oven/bun:1.4.5", dockerfile: ".auto/Dockerfile" }]) {
      expect(failureOf({ runtime: "container", run: "true", ...sources })).toContain(
        'runtime "container" takes exactly one of image or dockerfile',
      );
    }
  });

  it("refuses the container fields on the other runtimes", () => {
    expect(decode({ runtime: "process", run: "true" })._tag).toBe("Success");
    for (const runtime of ["process", "sandbox"]) {
      for (const [field, value] of [
        ["image", "oven/bun:1.4.5"],
        ["dockerfile", ".auto/Dockerfile"],
        ["docker", true],
        ["cache", ["bun:/cache"]],
        ["resources", { cpus: 1 }],
      ] as const) {
        expect(failureOf({ runtime, run: "true", [field]: value })).toContain(
          `${field} is for runtime "container"`,
        );
      }
    }
  });

  it("names the runtimes when the runtime is unknown", () => {
    expect(failureOf({ runtime: "isolate", run: "true" })).toContain(
      'runtime is one of "process", "container", "sandbox"',
    );
  });
});
