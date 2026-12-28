import { lstatSync } from "node:fs";
import { join, posix } from "node:path";
import { ancestorsOf } from "../shared/repository.ts";
import { remember } from "../shared/remember.ts";
import { APPROVALS_FILE } from "../since/approvals.ts";
import { git } from "../since/git.ts";

const DOT_STAND_IN = "\uE000";
export const UNDECODABLE = "\uFFFD";

export function listFiles(directory: string): readonly string[] {
  const listed = git(directory, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  return [...new Set(listed.toString().split("\0"))].filter(
    (path) => path !== "" && (path.includes(UNDECODABLE) || isFileOrLink(join(directory, path))),
  );
}

export function fileMatcher(patterns: readonly string[]): (path: string) => boolean {
  const isListed = remember((path: string) =>
    patterns.some((pattern) => path === pattern || posix.matchesGlob(hideDots(path), hideDots(pattern))),
  );
  return (path) =>
    posix.basename(path) !== APPROVALS_FILE &&
    [path, ...ancestorsOf(path)].some((place) => place !== "" && isListed(place));
}

function hideDots(text: string): string {
  return text.replaceAll(".", DOT_STAND_IN);
}

function isFileOrLink(path: string): boolean {
  try {
    const stats = lstatSync(path);
    return stats.isFile() || stats.isSymbolicLink();
  } catch {
    return false;
  }
}
