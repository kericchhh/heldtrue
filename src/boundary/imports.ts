import { join } from "node:path";
import type { ImportFact } from "../compiler/compiler.ts";
import { findFiles, readForbidden } from "./entries.ts";
import type { Entry } from "./entries.ts";
import { isCode } from "./modules.ts";
import type { Project, Target } from "./modules.ts";
import type { Packages } from "../shared/packages.ts";
import { quote, quoteInFull } from "../shared/quote.ts";
import { followReexports } from "./reexports.ts";
import type { Problem } from "../shared/problem.ts";
import { RULES_FILE } from "../rules/root.ts";
import type { ImportBoundary, Rule } from "../rules/rules.ts";

type Finding = Pick<Problem, "status" | "message" | "fix">;

export const COMPONENT_FILE = /\.(vue|svelte|astro|mdx)$/u;

export interface Scope {
  readonly rule: Rule;
  readonly from: readonly string[];
  readonly forbidden: readonly Entry[];
}

export function readScope(
  realRoot: string,
  rule: Rule,
  { from, cannotImport, line }: ImportBoundary,
  packages: Packages,
) {
  const fromFiles = findFiles(realRoot, from) ?? new Set<string>();
  const entries = cannotImport.map((text) => ({ text, entry: readForbidden(realRoot, text, packages) }));
  const unmatched = entries
    .filter(({ entry }) => entry.kind === "files" && entry.files.size === 0)
    .map(({ text }) => text);
  const location = { rule: rule.id, file: RULES_FILE, line };
  const problems = [...(fromFiles.size === 0 ? [from] : []), ...unmatched].map((text): Problem => ({
    ...location,
    status: "broken link",
    message: `boundary ${quote(text)} matches no files`,
    fix: "create the file or correct the link",
  }));
  const readable = [...fromFiles].filter((file) => isCode(file) || COMPONENT_FILE.test(file));
  if (fromFiles.size > 0 && readable.length === 0) {
    problems.push({
      ...location,
      status: "not checked",
      message: `boundary ${quote(from)} has no code to check`,
      fix: "link to code files",
    });
  }
  return { scope: { rule, from: readable, forbidden: entries.map(({ entry }) => entry) }, problems };
}

export function checkFile(
  { root, compiler, modules }: Project,
  file: string,
  { rule, forbidden }: Scope,
): readonly Problem[] {
  if (!isCode(file)) {
    const fix = "verify it by hand; heldtrue cannot yet";
    return [{ status: "not checked", rule: rule.id, file, line: 1, message: "imports cannot be read", fix }];
  }
  compiler.requireProject(join(root, file));
  const others = forbidden.filter((entry) => entry.kind === "package" || !entry.files.has(file));
  const findForbidden = (target: Target) => findForbiddenName(target, others);
  const checkImport = ({ reference, names }: ImportFact): readonly Finding[] => {
    if (reference === undefined) {
      return [{ status: "not checked", message: "import path is computed", fix: "use a string literal" }];
    }
    const target = modules.resolve(file, reference);
    const isStop = (candidate: Target) => candidate.isMissing || findForbidden(candidate) !== undefined;
    if (isStop(target))
      return [describeImport(rule, target, { name: findForbidden(target), through: "", isUnclear: false })];
    const through = ` through ${quoteInFull(target.file ?? target.specifier)}`;
    return followReexports(modules, target, names, isStop).map(({ target: stop, isUnclear }) =>
      describeImport(rule, stop, { name: findForbidden(stop), through, isUnclear }),
    );
  };
  return modules
    .read(file)
    .imports.flatMap((fact) =>
      checkImport(fact).map((finding) => ({ rule: rule.id, file, line: fact.line, ...finding })),
    );
}

function describeImport(
  { level }: Rule,
  { specifier }: Target,
  {
    name,
    through,
    isUnclear,
  }: { readonly name: string | undefined; readonly through: string; readonly isUnclear: boolean },
): Finding {
  if (name === undefined) {
    const message = `cannot resolve ${quoteInFull(specifier)}${through}`;
    return { status: "not checked", message, fix: "correct the import" };
  }
  if (isUnclear) {
    const message = `may import ${quoteInFull(name)}${through}`;
    return { status: "not checked", message, fix: "import from the source directly" };
  }
  return { status: level, message: `imports ${quoteInFull(name)}${through}`, fix: "remove this import" };
}

function findForbiddenName({ file, declaration, specifier }: Target, forbidden: readonly Entry[]): string | undefined {
  const path = [file, declaration].find(
    (candidate) =>
      candidate !== undefined && forbidden.some((entry) => entry.kind === "files" && entry.files.has(candidate)),
  );
  if (path !== undefined) return path;
  return forbidden.some((entry) => entry.kind === "package" && entry.matches(specifier)) ? specifier : undefined;
}
