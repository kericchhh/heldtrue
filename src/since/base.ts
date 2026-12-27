import { isUtf8 } from "node:buffer";
import { join, posix } from "node:path";
import { RULES_FILE } from "../rules/root.ts";
import { parseRules } from "../rules/rules.ts";
import type { RulesSource } from "../rules/rules.ts";
import { quote } from "../shared/quote.ts";
import { isFile } from "../shared/repository.ts";
import { formatSourceError } from "../shared/result.ts";
import { unifyLines } from "../shared/unify-lines.ts";
import { gitLine, gitWarnings } from "./git.ts";
import { openTree } from "./tree.ts";
import type { Tree, TreeFile } from "./tree.ts";

export interface Base {
  readonly top: string;
  readonly prefix: string;
  readonly commit: string;
  readonly tree: Tree;
}

export interface BaseRules {
  readonly own: BaseFile | undefined;
  readonly deleted: readonly BaseFile[];
  readonly readFile: (path: string) => string | undefined;
}

interface BaseFile extends RulesSource {
  readonly file: string;
}

interface LostFile extends RulesSource {
  readonly path: string;
}

type Parsed = RulesSource | { readonly problem: string };

const UNKNOWN_REF = "unknown git ref";

export function openBase(root: string, ref: string): Base {
  if (ref.startsWith("-")) throw new Error('a git ref cannot start with "-"');
  const top = gitLine(root, ["rev-parse", "--show-toplevel"]);
  const prefix = gitLine(root, ["rev-parse", "--show-prefix"]);
  const commit = findMergeBase(root, ref);
  return { top, prefix, commit, tree: openTree(root, commit) };
}

export function readBaseRules({ top, prefix, tree }: Base): BaseRules {
  const files = tree.files.filter(({ path }) => posix.basename(path) === RULES_FILE);
  const readFile = (path: string) => tree.follow(`${prefix}${path}`)?.toString();
  const own = files.find((candidate) => candidate.path === `${prefix}${RULES_FILE}`);
  const gone = files.filter(({ path }) => !isFile(join(top, path))).flatMap((file) => readLost(tree, file));
  const locate = ({ path, ...source }: LostFile) => ({ ...source, file: posix.relative(prefix, path) });
  if (own === undefined) {
    const moved = onlyCandidate(gone);
    return { own: moved && locate(moved), deleted: [], readFile };
  }
  const deleted = gone.filter(({ path }) => path.startsWith(prefix)).map(locate);
  return { own: { ...readRules(tree, own), file: RULES_FILE }, deleted, readFile };
}

function findMergeBase(root: string, ref: string): string {
  const revision = `${ref}^{commit}`;
  const commit = gitLine(root, ["rev-parse", "--verify", "--quiet", revision], UNKNOWN_REF);
  if (!/^[0-9a-f]+$/u.test(commit)) throw new Error(UNKNOWN_REF);
  const warnings = gitWarnings(root, ["-c", "core.warnAmbiguousRefs=true", "rev-parse", "--verify", revision]);
  if (warnings.includes("is ambiguous")) throw new Error("ambiguous git ref (use its full name, like refs/heads/main)");
  const noMergeBase = "no merge base with HEAD (fetch the full history)";
  const [mergeBase = "", ...others] = gitLine(root, ["merge-base", "--all", commit, "HEAD"], noMergeBase).split("\n");
  if (others.length > 0) throw new Error("several merge bases with HEAD (merge the ref into your branch first)");
  return mergeBase;
}

function onlyCandidate(gone: readonly LostFile[]): LostFile | undefined {
  const [moved, ...others] = gone;
  if (moved === undefined || others.length === 0) return moved;
  const paths = [moved, ...others].map(({ path }) => quote(path)).join(", ");
  throw new Error(`this ${RULES_FILE} could replace any of ${paths}`);
}

function readLost(tree: Tree, file: TreeFile): readonly LostFile[] {
  const parsed = parseBaseFile(tree, file);
  return "problem" in parsed || parsed.rules.length === 0 ? [] : [{ ...parsed, path: file.path }];
}

function readRules(tree: Tree, file: TreeFile): RulesSource {
  const parsed = parseBaseFile(tree, file);
  if ("problem" in parsed) throw new Error(`at the merge base, ${parsed.problem}`);
  return parsed;
}

function parseBaseFile(tree: Tree, file: TreeFile): Parsed {
  const { path } = file;
  if (!file.isRegular) return { problem: `${path} is not a regular file` };
  const content = tree.read(file);
  if (!isUtf8(content)) return { problem: `${path} is not valid UTF-8` };
  const text = new TextDecoder().decode(content);
  const rules = parseRules(text);
  return rules.ok ? { text: unifyLines(text), rules: rules.value } : { problem: formatSourceError(path, rules.error) };
}
