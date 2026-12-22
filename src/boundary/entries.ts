import { execFileSync } from "node:child_process";
import { globSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, normalize } from "node:path";
import type { Packages } from "../shared/packages.ts";
import { isInside, locateFile } from "../shared/repository.ts";

export type Entry =
  | { readonly kind: "files"; readonly files: ReadonlySet<string> }
  | { readonly kind: "package"; readonly matches: (specifier: string) => boolean };

const GLOB_CHARACTERS = /[*?[\]{}]/u;
const PACKAGE_NAME = /^(@[^/]+\/)?[^/@]+$/u;
const SCOPE_WILDCARD = /^(@[^/]+)\/\*{1,2}$/u;
const SKIPPED_FOLDERS = ["node_modules", ".git"];
const SKIPPED = SKIPPED_FOLDERS.map((name) => `**/${name}`);

export function readForbidden(realRoot: string, entry: string, packages: Packages): Entry {
  const files = findFiles(realRoot, entry);
  if (files !== undefined && files.size > 0) return { kind: "files", files };
  const [, scope] = SCOPE_WILDCARD.exec(entry) ?? [];
  const isPackage = files === undefined && (PACKAGE_NAME.test(entry) || packages.isKnown(entry));
  if (scope === undefined && !isPackage) return { kind: "files", files: new Set() };
  const prefix = `${withoutScheme(scope ?? entry)}/`;
  return { kind: "package", matches: (specifier) => `${withoutScheme(specifier)}/`.startsWith(prefix) };
}

function withoutScheme(name: string): string {
  return name.replace(/^node:/u, "");
}

export function findFiles(realRoot: string, entry: string): ReadonlySet<string> | undefined {
  const path = normalize(entry);
  if (isAbsolute(path) || !isInside(realRoot, join(realRoot, path))) return new Set();
  const entryPath = join(realRoot, path);
  const isWritten = existing(entryPath) !== undefined;
  if (!isWritten && !GLOB_CHARACTERS.test(path)) return undefined;
  const files = isWritten ? walk(entryPath) : expandGlob(realRoot, path);
  return new Set(files.map((file) => locateFile(realRoot, file)).filter((file) => file !== undefined));
}

export function readIgnored(realRoot: string): (file: string) => boolean {
  const ignored = new Set(listIgnored(realRoot));
  return (file) =>
    ignored.has(file) || file.split("/").some((_, index, parts) => ignored.has(`${parts.slice(0, index).join("/")}/`));
}

function listIgnored(cwd: string): readonly string[] {
  const args = ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"];
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: Infinity,
      stdio: ["ignore", "pipe", "ignore"],
    }).split("\0");
  } catch {
    return [];
  }
}

function walk(path: string): readonly string[] {
  if (existing(path)?.isDirectory() !== true) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((child) => {
    const childPath = join(path, child.name);
    if (!child.isDirectory()) return [childPath];
    return SKIPPED_FOLDERS.includes(child.name) ? [] : walk(childPath);
  });
}

function expandGlob(cwd: string, pattern: string): readonly string[] {
  const matches = globSync(pattern, { cwd, exclude: SKIPPED });
  const matched = new Set(matches);
  return matches
    .filter((match) => match === "." || !matched.has(dirname(match)))
    .flatMap((match) => {
      const path = join(cwd, match);
      if (existing(path)?.isDirectory() !== true) return [path];
      return globSync("**", { cwd: path, exclude: SKIPPED }).map((file) => join(path, file));
    });
}

function existing(path: string) {
  return statSync(path, { throwIfNoEntry: false });
}
