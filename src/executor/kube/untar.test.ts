import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Result } from "effect";
import { sh } from "../testing.ts";
import { extractEntries, parseTar, safeRelativePath } from "./untar.ts";

const encoder = new TextEncoder();

/** One ustar block for `name` (at most 100 bytes) of `type`, then its data padded to 512. */
const entry = (name: string, type: string, data = ""): Uint8Array => {
  const body = encoder.encode(data);
  const header = new Uint8Array(512);
  const put = (at: number, value: string) => header.set(encoder.encode(value), at);
  put(0, name);
  put(100, "0000644\0");
  put(108, "0000000\0");
  put(116, "0000000\0");
  put(124, `${body.length.toString(8).padStart(11, "0")}\0`);
  put(136, "00000000000\0");
  put(156, type);
  put(257, "ustar\0");
  put(263, "00");
  put(148, "        ");
  const sum = header.reduce((total, byte) => total + byte, 0);
  put(148, `${sum.toString(8).padStart(6, "0")}\0 `);
  const padded = new Uint8Array(Math.ceil(body.length / 512) * 512);
  padded.set(body);
  const out = new Uint8Array(512 + padded.length);
  out.set(header);
  out.set(padded, 512);
  return out;
};

const archive = (...parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  const size = parts.reduce((total, part) => total + part.length, 0) + 1024;
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const paths = (bytes: Uint8Array) => {
  const parsed = parseTar(bytes);
  if (Result.isFailure(parsed)) throw new Error(parsed.failure);
  return parsed.success.map((item) => `${item.kind}:${item.path}`);
};

describe("safeRelativePath", () => {
  it("keeps paths inside the root and refuses absolute and .. paths", () => {
    expect(safeRelativePath("./steps/a.json")).toBe("steps/a.json");
    expect(safeRelativePath("./")).toBe("");
    expect(safeRelativePath("a//b/./c")).toBe("a/b/c");
    expect(safeRelativePath("/etc/passwd")).toBeNull();
    expect(safeRelativePath("../escape")).toBeNull();
    expect(safeRelativePath("a/../../escape")).toBeNull();
  });
});

describe("parseTar", () => {
  it("reads files and directories, and marks symlinks, links and devices skipped", () => {
    const bytes = archive(
      entry("./", "5"),
      entry("./steps/", "5"),
      entry("./steps/a.json", "0", '{"a":1}'),
      entry("./link", "2"),
      entry("./hard", "1"),
      entry("./fifo", "6"),
    );
    expect(paths(bytes)).toEqual([
      "directory:steps",
      "file:steps/a.json",
      "skipped:link",
      "skipped:hard",
      "skipped:fifo",
    ]);
  });

  it("takes GNU long names and pax paths", () => {
    const long = `./${"d".repeat(120)}/file.txt`;
    const paxRecord = (value: string) => {
      // The length prefix counts itself; find the fixed point.
      let text = `0 path=${value}\n`;
      for (let size = text.length; ; size = text.length) {
        text = `${size} path=${value}\n`;
        if (text.length === size) return text;
      }
    };
    const bytes = archive(
      entry("././@LongLink", "L", `${long}\0`),
      entry("ignored", "0", "one"),
      entry("./PaxHeaders/x", "x", paxRecord("./pax/name.json")),
      entry("./short", "0", "two"),
    );
    expect(paths(bytes)).toEqual([`file:${long.slice(2)}`, "file:pax/name.json"]);
  });

  it("refuses an entry that leaves the directory, a bad checksum, and a truncated archive", () => {
    const escape = parseTar(archive(entry("../escape", "0", "x")));
    expect(Result.isFailure(escape) && escape.failure).toContain("leaves the directory");
    const absolute = parseTar(archive(entry("/etc/cron.d/x", "0", "x")));
    expect(Result.isFailure(absolute)).toBe(true);

    const corrupt = archive(entry("./a", "0", "x"));
    corrupt[0] = "b".charCodeAt(0);
    const bad = parseTar(corrupt);
    expect(Result.isFailure(bad) && bad.failure).toContain("bad header checksum");

    const truncated = entry("./a", "0", "x".repeat(2000)).subarray(0, 1024);
    const short = parseTar(truncated);
    expect(Result.isFailure(short) && short.failure).toBe("the archive is truncated");
  });

  it.live("reads what the host's tar writes, and extracts only files and directories", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "auto-untar-src-" });
      const target = yield* fs.makeTempDirectoryScoped({ prefix: "auto-untar-dst-" });
      const deep = `nested/${"n".repeat(110)}`;
      yield* sh(
        source,
        `mkdir -p steps ${deep} && printf '{"ok":true}' > result.json && printf 1 > steps/a.json && printf deep > ${deep}/file && chmod 755 steps/a.json && ln -s /etc/passwd leak && COPYFILE_DISABLE=1 tar -cf ../archive.tar .`,
      );
      const bytes = yield* fs.readFile(`${source}/../archive.tar`);
      yield* fs.remove(`${source}/../archive.tar`);
      const parsed = parseTar(bytes);
      if (Result.isFailure(parsed)) return expect.unreachable(parsed.failure);
      const skipped = yield* extractEntries(parsed.success, target);
      expect(skipped).toBe(1);
      expect(yield* fs.readFileString(`${target}/result.json`)).toBe('{"ok":true}');
      expect(yield* fs.readFileString(`${target}/${deep}/file`)).toBe("deep");
      expect(((yield* fs.stat(`${target}/steps/a.json`)).mode & 0o777).toString(8)).toBe("755");
      expect(yield* fs.exists(`${target}/leak`)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
