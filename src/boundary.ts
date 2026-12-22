import { realpathSync } from "node:fs";
import type { Producer } from "./check.ts";
import { openCompiler } from "./compiler.ts";
import type { Compiler, ImportFact } from "./compiler.ts";
import { findFiles, readForbidden } from "./entries.ts";
import type { Entry } from "./entries.ts";
import { isCode, openModules } from "./modules.ts";
import type { Modules, Target } from "./modules.ts";
import { openPackages } from "./packages.ts";
import type { Packages } from "./packages.ts";
import { quote, quoteInFull } from "./quote.ts";
import { followReexports } from "./reexports.ts";
import type { Problem } from "./report.ts";
import { RULES_FILE } from "./root.ts";
import type { Boundary, Rule } from "./rules.ts";

type Finding = Pick<Problem, "status" | "message" | "fix">;

const COMPONENT_FILE = /\.(vue|svelte|astro|mdx)$/;

interface Scope {
  readonly rule: Rule;
  readonly from: readonly string[];
  readonly forbidden: readonly Entry[];
}

export const checkBoundaries: Producer = ({ root, rules, fail }) => {
  const realRoot = realpathSync.native(root);
  const packages = openPackages(realRoot);
  const problems: Problem[] = [];
  const scopes: Scope[] = [];
  for (const rule of rules) {
    if (rule.boundary === undefined) continue;
    try {
      const { scope, problems: found } = readScope(realRoot, rule, rule.boundary, packages);
      problems.push(...found);
      if (scope.from.length > 0) scopes.push(scope);
    } catch (cause) {
      fail(rule, cause);
    }
  }
  if (scopes.length === 0) return Promise.resolve(problems);

  let compiler: Compiler | undefined;
  try {
    compiler = openCompiler(realRoot);
    const modules = openModules(realRoot, compiler, packages);
    for (const scope of scopes) {
      for (const file of scope.from) {
        try {
          problems.push(...checkFile(file, scope, modules));
        } catch (cause) {
          fail(scope.rule, cause);
        }
      }
    }
  } catch (cause) {
    for (const { rule } of scopes) fail(rule, cause);
  } finally {
    compiler?.close();
  }
  return Promise.resolve(problems);
};

function readScope(realRoot: string, rule: Rule, { from, cannotImport, line }: Boundary, packages: Packages) {
  const fromFiles = findFiles(realRoot, from) ?? new Set<string>();
  const entries = cannotImport.map((text) => ({ text, entry: readForbidden(realRoot, text, packages) }));
  const unmatched = entries.filter(({ entry }) => entry.kind === "files" && entry.files.size === 0).map(({ text }) => text);
  const location = { rule: rule.id, file: RULES_FILE, line };
  const problems = [...(fromFiles.size === 0 ? [from] : []), ...unmatched].map((text): Problem => ({
    ...location, status: "broken link", message: `boundary ${quote(text)} matches no files`, fix: "create the file or correct the link",
  }));
  const readable = [...fromFiles].filter((file) => isCode(file) || COMPONENT_FILE.test(file));
  if (fromFiles.size > 0 && readable.length === 0) {
    problems.push({ ...location, status: "not checked", message: `boundary ${quote(from)} has no code to check`, fix: "link to code files" });
  }
  return { scope: { rule, from: readable, forbidden: entries.map(({ entry }) => entry) }, problems };
}

function checkFile(file: string, { rule, forbidden }: Scope, modules: Modules): readonly Problem[] {
  if (!isCode(file)) {
    const fix = "verify it by hand; heldtrue cannot yet";
    return [{ status: "not checked", rule: rule.id, file, line: 1, message: "imports cannot be read", fix }];
  }
  const others = forbidden.filter((entry) => entry.kind === "package" || !entry.files.has(file));
  const forbiddenName = (target: Target) => findForbiddenName(target, others);
  return modules.read(file).imports.flatMap((fact) =>
    checkImport(file, fact, rule.level, modules, forbiddenName).map((finding) => ({ rule: rule.id, file, line: fact.line, ...finding })));
}

function checkImport(
  file: string,
  { reference, names }: ImportFact,
  status: Rule["level"],
  modules: Modules,
  forbiddenName: (target: Target) => string | undefined,
): readonly Finding[] {
  if (reference === undefined) {
    return [{ status: "not checked", message: "import path is computed", fix: "use a string literal" }];
  }
  const report = (target: Target, through: string, isUnclear = false): Finding => {
    const name = forbiddenName(target);
    if (name === undefined) {
      return { status: "not checked", message: `cannot resolve ${quoteInFull(target.specifier)}${through}`, fix: "correct the import" };
    }
    return isUnclear
      ? { status: "not checked", message: `may import ${quoteInFull(name)}${through}`, fix: "import from the source directly" }
      : { status, message: `imports ${quoteInFull(name)}${through}`, fix: "remove this import" };
  };
  const target = modules.resolve(file, reference);
  const isStop = (candidate: Target) => candidate.isMissing || forbiddenName(candidate) !== undefined;
  if (isStop(target)) return [report(target, "")];
  const through = ` through ${quoteInFull(target.file ?? target.specifier)}`;
  return followReexports(modules, target, names, isStop).map(({ target: stop, isUnclear }) => report(stop, through, isUnclear));
}

function findForbiddenName({ file, declaration, specifier }: Target, forbidden: readonly Entry[]): string | undefined {
  const path = [file, declaration].find((candidate) =>
    candidate !== undefined && forbidden.some((entry) => entry.kind === "files" && entry.files.has(candidate)));
  if (path !== undefined) return path;
  return forbidden.some((entry) => entry.kind === "package" && entry.matches(specifier)) ? specifier : undefined;
}
