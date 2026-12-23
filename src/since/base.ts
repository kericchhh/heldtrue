import { isUtf8 } from "node:buffer";
import { join } from "node:path";
import { RULES_FILE } from "../rules/root.ts";
import { formatRuleError, parseRules } from "../rules/rules.ts";
import type { Rule } from "../rules/rules.ts";
import { quote } from "../shared/quote.ts";
import { isFile } from "../shared/repository.ts";
import { git, gitLine, gitWarnings } from "./git.ts";

interface BaseFile {
  readonly mode: string;
  readonly object: string;
  readonly path: string;
}

export interface BaseRules {
  readonly rules: readonly Rule[] | undefined;
  readonly isElsewhere: boolean;
  readonly deleted: readonly { readonly file: string; readonly rules: readonly Rule[] }[];
}

interface LostFile {
  readonly path: string;
  readonly rules: readonly Rule[];
}

type Parsed = { readonly rules: readonly Rule[] } | { readonly problem: string };

const TREE_ENTRY = /^(\d+) \w+ (\w+)\t(.+)$/su;
const REGULAR_FILE_MODE = "100";
const UNKNOWN_REF = "unknown git ref";

export function readBaseRules(root: string, ref: string): BaseRules {
  if (ref.startsWith("-")) throw new Error('a git ref cannot start with "-"');
  const top = gitLine(root, ["rev-parse", "--show-toplevel"]);
  const prefix = gitLine(root, ["rev-parse", "--show-prefix"]);
  const files = listRulesFiles(root, findMergeBase(root, ref));
  const own = files.find((candidate) => candidate.path === `${prefix}${RULES_FILE}`);
  const gone = files.filter(({ path }) => !isFile(join(top, path))).flatMap((file) => readLost(root, file));
  if (own === undefined) {
    const moved = onlyCandidate(gone);
    return { rules: moved?.rules, isElsewhere: moved !== undefined, deleted: [] };
  }
  const deleted = gone
    .filter(({ path }) => path.startsWith(prefix))
    .map(({ path, rules }) => ({ file: path.slice(prefix.length), rules }));
  return { rules: readRules(root, own), isElsewhere: false, deleted };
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

function listRulesFiles(root: string, commit: string): readonly BaseFile[] {
  const entries = git(root, ["ls-tree", "-r", "-z", "--full-tree", commit]).toString().split("\0");
  return entries.flatMap((entry) => {
    const [, mode, object, path] = TREE_ENTRY.exec(entry) ?? [];
    if (mode === undefined || object === undefined || path === undefined) return [];
    return `/${path}`.endsWith(`/${RULES_FILE}`) ? [{ mode, object, path }] : [];
  });
}

function onlyCandidate(gone: readonly LostFile[]): LostFile | undefined {
  const [moved, ...others] = gone;
  if (moved === undefined || others.length === 0) return moved;
  const paths = [moved, ...others].map(({ path }) => quote(path)).join(", ");
  throw new Error(`this ${RULES_FILE} could replace any of ${paths}`);
}

function readLost(root: string, file: BaseFile): readonly LostFile[] {
  const parsed = parseBaseFile(root, file);
  return "problem" in parsed || parsed.rules.length === 0 ? [] : [{ path: file.path, rules: parsed.rules }];
}

function readRules(root: string, file: BaseFile): readonly Rule[] {
  const parsed = parseBaseFile(root, file);
  if ("problem" in parsed) throw new Error(`at the merge base, ${parsed.problem}`);
  return parsed.rules;
}

function parseBaseFile(root: string, { mode, object, path }: BaseFile): Parsed {
  if (!mode.startsWith(REGULAR_FILE_MODE)) return { problem: `${path} is not a regular file` };
  const content = git(root, ["cat-file", "blob", object]);
  if (!isUtf8(content)) return { problem: `${path} is not valid UTF-8` };
  const rules = parseRules(new TextDecoder().decode(content));
  return rules.ok ? { rules: rules.value } : { problem: formatRuleError(path, rules.error) };
}
