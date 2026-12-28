import type { Names } from "./call.ts";
import type { LinkedTest } from "./evidence.ts";

export const PATH_SEPARATOR = " > ";
const SYNTAX = /[\\^$.*+?()[\]{}|]/gu;

export function isNamed(path: readonly (string | undefined)[], name: string): boolean {
  return path.some((part, index) => part === name || path.slice(0, index + 1).join(PATH_SEPARATOR) === name);
}

export function toPattern(names: readonly string[]): RegExp {
  const patterns = names.map((name) => {
    const parts = name.split(PATH_SEPARATOR).map((part) => part.replaceAll(SYNTAX, String.raw`\$&`));
    return parts.join("(?: > | )");
  });
  return new RegExp(patterns.join("|"), "u");
}

export function groupNames(
  tests: readonly LinkedTest[],
  needsWholeFile = ({ link }: LinkedTest) => link.fragment === undefined,
): Names {
  const whole = new Set(tests.filter(needsWholeFile).map(({ target }) => target.file));
  const names: Record<string, string[]> = {};
  for (const { link, target } of tests) {
    if (link.fragment !== undefined && !whole.has(target.file)) (names[target.file] ??= []).push(link.fragment);
  }
  return names;
}
