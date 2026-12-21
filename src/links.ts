import { quote } from "./quote.ts";
import { fail, succeed } from "./result.ts";
import type { Result } from "./result.ts";
import type { Link, Rule } from "./rules.ts";

export interface RepositoryFiles {
  readonly read: (path: string) => string | undefined;
}

const LINK_KEYS = ["test", "prove"] as const;
const STARTS_WITH_IDENTIFIER = /^[\p{ID_Continue}$]/u;
const MAX_CHARACTER_UNITS = 2;

export function checkLinks(rules: readonly Rule[], files: RepositoryFiles): Result<readonly Rule[]> {
  const contents = new Map<string, string>();
  for (const rule of rules) {
    for (const key of LINK_KEYS) {
      const link = rule[key];
      if (link === undefined) continue;
      const problem = findProblem(link, files, contents);
      if (problem !== undefined) return fail(link.line, `${key} ${quote(link.file)} ${problem}`);
    }
  }
  return succeed(rules);
}

function findProblem(
  { file, fragment }: Link,
  files: RepositoryFiles,
  contents: Map<string, string>,
): string | undefined {
  let content = contents.get(file);
  if (content === undefined) {
    try {
      content = files.read(file);
    } catch {
      return "cannot be read";
    }
    if (content === undefined) return "does not exist";
    contents.set(file, content);
  }
  return fragment === undefined || hasFragment(content, fragment) ? undefined : `has no ${quote(fragment)}`;
}

function hasFragment(content: string, fragment: string): boolean {
  let at = content.indexOf(fragment);
  while (at !== -1) {
    if (!splitsIdentifier(content, at) && !splitsIdentifier(content, at + fragment.length)) return true;
    at = content.indexOf(fragment, at + 1);
  }
  return false;
}

function splitsIdentifier(content: string, at: number): boolean {
  const before = Array.from(content.slice(Math.max(0, at - MAX_CHARACTER_UNITS), at)).at(-1) ?? "";
  const after = content.slice(at, at + MAX_CHARACTER_UNITS);
  return STARTS_WITH_IDENTIFIER.test(before) && STARTS_WITH_IDENTIFIER.test(after);
}
