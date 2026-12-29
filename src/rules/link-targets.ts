import { quote } from "../shared/quote.ts";
import { describeReadFailure } from "../shared/read-error.ts";
import { remember } from "../shared/remember.ts";
import { fileReader } from "../shared/repository.ts";
import type { Link } from "./rules.ts";

export interface LinkProblem {
  readonly message: string;
  readonly fix: string;
}

interface LinkedFile {
  readonly has: (fragment: string) => boolean;
}

const STARTS_WITH_IDENTIFIER = /^[\p{ID_Continue}$]/u;
const MAX_CHARACTER_UNITS = 2;

export function linkChecker(root: string): (key: string, link: Link) => LinkProblem | undefined {
  const readFile = fileReader(root);
  const readLinked = remember((file: string): LinkedFile | LinkProblem => {
    try {
      const content = readFile(file);
      if (content !== undefined) return { has: remember((fragment: string) => hasFragment(content, fragment)) };
      return { message: "does not exist", fix: "create the file or correct the link" };
    } catch (cause) {
      return { message: describeReadFailure(cause), fix: "link to a readable text file in the repository" };
    }
  });
  return (key, { file, fragment }) => {
    const linked = readLinked(file);
    const problem = "has" in linked ? findMissingFragment(linked, key, fragment) : linked;
    return problem && { ...problem, message: `${key} ${quote(file)} ${problem.message}` };
  };
}

function findMissingFragment({ has }: LinkedFile, key: string, fragment?: string): LinkProblem | undefined {
  if (key === "test" || fragment === undefined || has(fragment)) return undefined;
  if (key === "code") {
    return {
      message: `has no declaration named ${quote(fragment)}`,
      fix: "name a top-level function, class or constant",
    };
  }
  return { message: `has no ${quote(fragment)}`, fix: "add it to the file or correct the link" };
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
