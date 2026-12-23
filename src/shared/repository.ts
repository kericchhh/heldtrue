import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { ReadError } from "./read-error.ts";
import type { ReadReason } from "./read-error.ts";

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const READ_FAILURES: ReadonlyMap<unknown, ReadReason> = new Map<unknown, ReadReason>([
  ["ENAMETOOLONG", "has a name that is too long"],
  ["EISDIR", "is a directory"],
  ["ELOOP", "has too many symbolic links"],
  ["EACCES", "is not permitted to be read"],
  ["EPERM", "is not permitted to be read"],
  ["ERR_ENCODING_INVALID_ENCODED_DATA", "is not valid UTF-8"],
]);

export function fileReader(root: string): (path: string) => string | undefined {
  let realRoot: string | undefined;
  return (path) => {
    try {
      realRoot ??= realpathSync.native(root);
      return readInside(realRoot, path);
    } catch (cause) {
      throwUnlessMissing(cause);
      return undefined;
    }
  };
}

export function ancestorsOf(path: string): readonly string[] {
  const parts = path.split("/");
  return parts.map((_, index) => parts.slice(0, index).join("/")).toReversed();
}

export function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

export function locateFile(realRoot: string, path: string): string | undefined {
  try {
    const target = realpathSync.native(resolve(realRoot, path));
    return isInside(realRoot, target) && statSync(target).isFile()
      ? relative(realRoot, target).split(sep).join("/")
      : undefined;
  } catch {
    return undefined;
  }
}

function readInside(realRoot: string, path: string): string {
  const target = realpathSync.native(join(realRoot, path));
  if (!isInside(realRoot, target)) throw new ReadError("is outside the repository");
  requireRegularFile(statSync(target));
  const descriptor = openSync(target, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    requireRegularFile(fstatSync(descriptor));
    return new TextDecoder("utf-8", { fatal: true }).decode(readBytes(descriptor));
  } finally {
    closeSync(descriptor);
  }
}

function readBytes(descriptor: number): Uint8Array {
  const buffer = Buffer.allocUnsafe(MAX_FILE_BYTES + 1);
  let length = 0;
  let count: number;
  do {
    count = readSync(descriptor, buffer, length, buffer.length - length, null);
    length += count;
  } while (count > 0 && length < buffer.length);
  if (length > MAX_FILE_BYTES) throw new ReadError("is larger than 4 MiB");
  return buffer.subarray(0, length);
}

export function isInside(directory: string, target: string): boolean {
  const path = relative(directory, target);
  return !isAbsolute(path) && path.split(sep)[0] !== "..";
}

function requireRegularFile(stats: Stats): void {
  if (stats.isDirectory()) throw new ReadError("is a directory");
  if (!stats.isFile()) throw new ReadError("is not a regular file");
}

function throwUnlessMissing(cause: unknown): void {
  const code = cause instanceof Error && "code" in cause ? cause.code : undefined;
  if (code === "ENOENT" || code === "ENOTDIR") return;
  const message = READ_FAILURES.get(code);
  if (message !== undefined) throw new ReadError(message);
  throw cause;
}
