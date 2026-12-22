import { quote } from "./quote.ts";
import { describeReadFailure } from "./read-error.ts";
import type { Link } from "./rules.ts";

export interface RepositoryFiles {
  readonly read: (path: string) => string | undefined;
}

export interface LinkProblem {
  readonly message: string;
  readonly fix: string;
}

interface CachedFile {
  readonly content: string;
  readonly fragments: Map<string, boolean>;
}

const STARTS_WITH_IDENTIFIER = /^[\p{ID_Continue}$]/u;
const MAX_CHARACTER_UNITS = 2;

export function linkChecker(files: RepositoryFiles): (key: string, link: Link) => LinkProblem | undefined {
  const contents = new Map<string, CachedFile | LinkProblem>();
  return (key, { file, fragment }) => {
    let cached = contents.get(file);
    if (cached === undefined) {
      cached = readLinked(file, files);
      contents.set(file, cached);
    }
    const problem = "content" in cached ? findMissingFragment(cached, key === "test" ? undefined : fragment) : cached;
    return problem && { ...problem, message: `${key} ${quote(file)} ${problem.message}` };
  };
}

function readLinked(file: string, files: RepositoryFiles): CachedFile | LinkProblem {
  try {
    const content = files.read(file);
    if (content !== undefined) return { content, fragments: new Map() };
    return { message: "does not exist", fix: "create the file or correct the link" };
  } catch (cause) {
    return { message: describeReadFailure(cause), fix: "link to a readable text file in the repository" };
  }
}

function findMissingFragment({ content, fragments }: CachedFile, fragment?: string): LinkProblem | undefined {
  if (fragment === undefined) return undefined;
  const found = fragments.get(fragment) ?? hasFragment(content, fragment);
  fragments.set(fragment, found);
  return found ? undefined : { message: `has no ${quote(fragment)}`, fix: "add it to the file or correct the link" };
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
