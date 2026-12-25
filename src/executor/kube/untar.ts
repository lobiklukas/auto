/**
 * Reads a tar the sandbox wrote (its `AUTO_STATE_DIR`) into a host directory.
 * The archive comes from the workflow, so it is untrusted: only regular files
 * and directories are written, never a symlink, hard link or device, and no
 * entry may name an absolute path or `..`. The worker parses it itself rather
 * than trusting the host's `tar` with those rules.
 *
 * Understood: ustar and GNU headers, GNU long names (`L`) and pax `path`
 * records (`x`); global pax headers (`g`) and long link names (`K`) are
 * ignored. A size in base-256 (over 8 GiB) is refused.
 */
import { Effect, FileSystem, Path, Result } from "effect";

const BLOCK = 512;

/** More entries than any state dir needs; a bound on what an archive can make the worker write. */
export const MAX_TAR_ENTRIES = 100_000;

export type TarEntry =
  | { readonly kind: "directory"; readonly path: string; readonly mode: number }
  | {
      readonly kind: "file";
      readonly path: string;
      readonly mode: number;
      readonly data: Uint8Array;
    }
  | { readonly kind: "skipped"; readonly path: string; readonly type: string };

const decoder = new TextDecoder();

/** A NUL-terminated string field. */
const field = (bytes: Uint8Array, start: number, length: number): string => {
  const slice = bytes.subarray(start, start + length);
  const end = slice.indexOf(0);
  return decoder.decode(end < 0 ? slice : slice.subarray(0, end));
};

/** An octal number field; null when malformed or in base-256. */
const octal = (bytes: Uint8Array, start: number, length: number): number | null => {
  if (((bytes[start] ?? 0) & 0x80) !== 0) return null;
  const text = field(bytes, start, length).replace(/[\s\0]/g, "");
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) return null;
  return Number.parseInt(text, 8);
};

const isZeroBlock = (block: Uint8Array): boolean => block.every((byte) => byte === 0);

/** The header's checksum: every byte summed with the checksum field read as spaces. */
const checksumOf = (header: Uint8Array): number => {
  let sum = 0;
  for (let index = 0; index < BLOCK; index++) {
    sum += index >= 148 && index < 156 ? 0x20 : (header[index] ?? 0);
  }
  return sum;
};

/** `path=` from a pax extended header's `<length> <key>=<value>\n` records. */
const paxPath = (data: Uint8Array): string | null => {
  let found: string | null = null;
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    if (space < 0) break;
    const length = Number.parseInt(decoder.decode(data.subarray(at, space)), 10);
    if (!Number.isInteger(length) || length <= 0 || at + length > data.length) break;
    const record = decoder.decode(data.subarray(space + 1, at + length - 1));
    const equals = record.indexOf("=");
    if (equals > 0 && record.slice(0, equals) === "path") found = record.slice(equals + 1);
    at += length;
  }
  return found;
};

/**
 * The entry's path relative to the archive's root, or null when it would
 * leave it (absolute, or with a `..` segment). `""` is the root itself.
 */
export const safeRelativePath = (name: string): string | null => {
  if (name.startsWith("/")) return null;
  const segments = name.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.some((segment) => segment === ".." || segment.includes("\0"))) return null;
  return segments.join("/");
};

/** The entries of a tar archive, or why it cannot be read. */
export const parseTar = (bytes: Uint8Array): Result.Result<ReadonlyArray<TarEntry>, string> => {
  const entries: Array<TarEntry> = [];
  let offset = 0;
  let longName: string | null = null;
  let paxName: string | null = null;
  while (offset + BLOCK <= bytes.length) {
    const header = bytes.subarray(offset, offset + BLOCK);
    if (isZeroBlock(header)) break;
    const checksum = octal(header, 148, 8);
    if (checksum === null || checksum !== checksumOf(header)) {
      return Result.fail(`not a tar archive (bad header checksum at byte ${offset})`);
    }
    const size = octal(header, 124, 12);
    if (size === null) return Result.fail(`an entry at byte ${offset} has an unreadable size`);
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) return Result.fail("the archive is truncated");
    const data = bytes.subarray(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    const type = String.fromCharCode(header[156] ?? 0);
    if (type === "L") {
      longName = field(data, 0, data.length);
      continue;
    }
    if (type === "x") {
      paxName = paxPath(data) ?? paxName;
      continue;
    }
    if (type === "g" || type === "K") continue;

    const magic = field(header, 257, 6);
    const version = field(header, 263, 2);
    // POSIX ustar has a name prefix; GNU's "ustar  " header uses that area for other fields.
    const prefix = magic === "ustar" && version === "00" ? field(header, 345, 155) : "";
    const name =
      paxName ??
      longName ??
      (prefix === "" ? field(header, 0, 100) : `${prefix}/${field(header, 0, 100)}`);
    longName = null;
    paxName = null;

    const path = safeRelativePath(name);
    if (path === null) return Result.fail(`an entry leaves the directory: ${JSON.stringify(name)}`);
    if (path === "") continue;
    if (entries.length >= MAX_TAR_ENTRIES) {
      return Result.fail(`more than ${MAX_TAR_ENTRIES} entries`);
    }
    const mode = octal(header, 100, 8) ?? 0o644;
    if (type === "0" || type === "\0" || type === "7") {
      entries.push({ kind: "file", path, mode, data });
    } else if (type === "5") {
      entries.push({ kind: "directory", path, mode });
    } else {
      entries.push({ kind: "skipped", path, type });
    }
  }
  return Result.succeed(entries);
};

/**
 * Writes the archive's files and directories under `dir` (which must exist
 * and be empty, so no path in it is a symlink). Answers how many entries were
 * skipped as neither.
 */
export const extractEntries = Effect.fn("extractEntries")(function* (
  entries: ReadonlyArray<TarEntry>,
  dir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let skipped = 0;
  for (const entry of entries) {
    const target = path.join(dir, ...entry.path.split("/"));
    switch (entry.kind) {
      case "directory":
        yield* fs.makeDirectory(target, { recursive: true, mode: (entry.mode & 0o777) | 0o700 });
        break;
      case "file":
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        // No setuid, setgid or sticky bit; always readable and writable by the worker.
        yield* fs.writeFile(target, entry.data, { mode: (entry.mode & 0o777) | 0o600 });
        break;
      case "skipped":
        skipped++;
        break;
    }
  }
  return skipped;
});
