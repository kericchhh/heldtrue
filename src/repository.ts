import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { RepositoryFiles } from "./links.ts";

const MAX_FILE_BYTES = 4 * 1024 * 1024;

export function diskFiles(root: string): RepositoryFiles {
  let realRoot: string | undefined;
  return {
    read: (path) => {
      try {
        realRoot ??= realpathSync.native(root);
        return readInside(realRoot, path);
      } catch (cause) {
        if (isMissing(cause)) return undefined;
        throw cause;
      }
    },
  };
}

function readInside(realRoot: string, path: string): string {
  const target = realpathSync.native(join(realRoot, path));
  if (!isInside(realRoot, target)) throw new Error("path leads outside the repository");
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
  if (length > MAX_FILE_BYTES) throw new Error(`file is larger than ${MAX_FILE_BYTES} bytes`);
  return buffer.subarray(0, length);
}

function isInside(directory: string, target: string): boolean {
  const path = relative(directory, target);
  return !isAbsolute(path) && path.split(sep)[0] !== "..";
}

function requireRegularFile(stats: Stats): void {
  if (!stats.isFile()) throw new Error("path is not a regular file");
}

function isMissing(cause: unknown): boolean {
  return cause instanceof Error && "code" in cause && (cause.code === "ENOENT" || cause.code === "ENOTDIR");
}
