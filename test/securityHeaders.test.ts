/**
 * The UI's security headers are written twice: `public/_headers` for the
 * Cloudflare site and the Caddyfile for the VM. This keeps them equal.
 */
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { fileURLToPath } from "node:url";

/** Caddy-only: Cloudflare sets HSTS for the zone. */
const CADDY_ONLY = new Set(["Strict-Transport-Security"]);

const read = (relative: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.readFileString(fileURLToPath(new URL(relative, import.meta.url))),
  );

/** The `Name: value` lines of the `/*` rule. */
const cloudflareHeaders = (file: string): Record<string, string> =>
  Object.fromEntries(
    file
      .split("\n")
      .filter((line) => /^\s+\S/.test(line))
      .map((line) => {
        const [name = "", ...value] = line.trim().split(": ");
        return [name, value.join(": ")];
      }),
  );

/** The `Name "value"` lines of the site's `header { … }` block. */
const caddyHeaders = (file: string): Record<string, string> => {
  const block = /\n\theader \{\n([\s\S]*?)\n\t\}/.exec(file)?.[1] ?? "";
  return Object.fromEntries(
    block
      .split("\n")
      .map((line) => /^\s*([\w-]+) "(.*)"$/.exec(line))
      .flatMap((match): Array<[string, string]> =>
        match?.[1] === undefined ? [] : [[match[1], match[2] ?? ""]],
      )
      .filter(([name]) => !CADDY_ONLY.has(name)),
  );
};

describe("security headers", () => {
  it.effect("are the same on the Cloudflare site and behind Caddy", () =>
    Effect.gen(function* () {
      const cloudflare = cloudflareHeaders(yield* read("../public/_headers"));
      const caddy = caddyHeaders(yield* read("../deploy/vm/Caddyfile"));
      expect(Object.keys(cloudflare)).toContain("Content-Security-Policy");
      expect(caddy).toEqual(cloudflare);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
