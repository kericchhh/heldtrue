import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { Producer } from "./check.ts";
import { ALL_BUT_DEFAULT, NAMESPACE, openCompiler } from "./compiler.ts";
import type { Binding, Compiler, ImportFact } from "./compiler.ts";
import { findFiles, readForbidden, readIgnored } from "./entries.ts";
import type { Entry } from "./entries.ts";
import { isCode, openModules } from "./modules.ts";
import type { Modules, Target } from "./modules.ts";
import { openPackages } from "./packages.ts";
import type { Packages } from "./packages.ts";
import { quote, quoteInFull } from "./quote.ts";
import { followReexports } from "./reexports.ts";
import type { Problem } from "./report.ts";
import { locateFile } from "./repository.ts";
import { RULES_FILE } from "./root.ts";
import type { ImportBoundary, LinkBoundary, Rule } from "./rules.ts";

type Finding = Pick<Problem, "status" | "message" | "fix">;

const COMPONENT_FILE = /\.(vue|svelte|astro|mdx)$/;

interface Scope {
  readonly rule: Rule;
  readonly from: readonly string[];
  readonly forbidden: readonly Entry[];
}

interface Owned {
  readonly rule: Rule;
  readonly owner: LinkBoundary;
}

type Fail = Parameters<Producer>[0]["fail"];

export const checkBoundaries: Producer = ({ root, rules, fail }) => {
  const realRoot = realpathSync.native(root);
  const packages = openPackages(realRoot);
  const problems: Problem[] = [];
  const scopes: Scope[] = [];
  const owned: Owned[] = [];
  const derived: Owned[] = [];
  for (const rule of rules) {
    if (rule.boundary === undefined) continue;
    if ("file" in rule.boundary) {
      (rule.boundary.key === "owner" ? owned : derived).push({ rule, owner: rule.boundary });
      continue;
    }
    try {
      const { scope, problems: found } = readScope(realRoot, rule, rule.boundary, packages);
      problems.push(...found);
      if (scope.from.length > 0) scopes.push(scope);
    } catch (cause) {
      fail(rule, cause);
    }
  }
  if (scopes.length + owned.length + derived.length === 0) return Promise.resolve(problems);

  let compiler: Compiler | undefined;
  try {
    compiler = openCompiler(realRoot);
    const modules = openModules(realRoot, compiler, packages);
    for (const scope of scopes) {
      for (const file of scope.from) {
        try {
          if (isCode(file)) compiler.requireProject(join(realRoot, file));
          problems.push(...checkFile(file, scope, modules));
        } catch (cause) {
          fail(scope.rule, cause);
        }
      }
    }
    if (owned.length + derived.length > 0) {
      const isIgnored = readIgnored(realRoot);
      const files = [...findFiles(realRoot, ".") ?? []].filter((file) => isCode(file) && !isIgnored(file));
      if (owned.length > 0) problems.push(...checkOwners(realRoot, files, owned, compiler, modules, fail));
      for (const link of derived) {
        try {
          problems.push(...checkDerived(realRoot, files, link, compiler, modules));
        } catch (cause) {
          fail(link.rule, cause);
        }
      }
    }
  } catch (cause) {
    for (const { rule } of [...scopes, ...owned, ...derived]) fail(rule, cause);
  } finally {
    compiler?.close();
  }
  return Promise.resolve(problems);
};

function readScope(realRoot: string, rule: Rule, { from, cannotImport, line }: ImportBoundary, packages: Packages) {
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

function checkOwners(
  realRoot: string, files: readonly string[], owned: readonly Owned[], compiler: Compiler, modules: Modules, fail: Fail,
): readonly Problem[] {
  try {
    const sources = new Set(files);
    const links = Array.from(sources, (from) =>
      modules.read(from).imports.flatMap(({ line, reference, names }) => {
        if (reference === undefined) return [];
        const { file, declaration, isMissing } = modules.resolve(from, reference);
        const to = file !== undefined && isCode(file) ? file : declaration;
        if (to !== undefined && isCode(to)) sources.add(to);
        return [{ from, line, reference, names, isMissing, to }];
      })).flat();
    const reaching = new Set(owned.flatMap(({ owner }) => locateFile(realRoot, owner.file) ?? []).filter(isCode));
    for (const file of reaching) for (const { from, to } of links) if (to === file) reaching.add(from);
    const findChanges = compiler.openProgram([...reaching], links);
    return owned.flatMap(({ rule, owner: link }): readonly Problem[] => {
      const { file: written, name } = link;
      const file = locateFile(realRoot, written);
      const changes = file !== undefined && isCode(file) ? findChanges(file, name) : undefined;
      if (changes === undefined) return [missingExport(rule, link, "variable")];
      const owner = quoteInFull(written);
      const unresolved = links.filter(({ from, names, isMissing }) =>
        isMissing && from !== file && mayBring(names, [name]));
      return [...unresolved.map(({ from, line: at, reference }): Problem => ({
        rule: rule.id, file: from, line: at, status: "not checked", message: `cannot resolve ${quoteInFull(reference.specifier)}`, fix: "correct the import",
      })), ...changes.map(({ isUnclear, ...at }): Problem => ({
        rule: rule.id, ...at,
        ...(isUnclear
          ? { status: "not checked", message: `may change ${quoteInFull(name)}`, fix: "verify it by hand" }
          : { status: rule.level, message: `changes ${quoteInFull(name)} owned by ${owner}`, fix: `change it through ${owner}` }),
      }))];
    });
  } catch (cause) {
    for (const { rule } of owned) fail(rule, cause);
    return [];
  }
}

function checkDerived(
  realRoot: string, files: readonly string[], { rule, owner: link }: Owned, compiler: Compiler, modules: Modules,
): readonly Problem[] {
  const { file: written, name, line } = link;
  const owner = locateFile(realRoot, written);
  const exported = owner !== undefined && isCode(owner) ? compiler.findExported(join(realRoot, owner), name) : undefined;
  if (exported === undefined) return [missingExport(rule, link, "function or variable")];
  if (exported.reads.length === 0) {
    const message = `boundary ${quote(name)} reads no property to compare`;
    return [{ status: "not checked", rule: rule.id, file: RULES_FILE, line, message, fix: "verify it by hand" }];
  }
  const isOwner = ({ file }: Target) => file === owner;
  const usesOwner = (from: string, { reference, name: imported }: Binding) => {
    const target = modules.resolve(from, reference);
    const reached = isOwner(target) ? [imported] : followReexports(modules, target, [imported], isOwner).map((stop) => stop.name);
    return mayBring(reached, exported.names);
  };
  return files.filter((file) => file !== owner).flatMap((file) => compiler.findComputations(join(realRoot, file), exported.ownName)
    .filter(({ reads, uses }) => exported.reads.every((property) => reads.includes(property)) && !uses.some((binding) => usesOwner(file, binding)))
    .map(({ line: at }): Problem => ({
      status: "warn", rule: rule.id, file, line: at,
      message: `works out its own ${quoteInFull(exported.ownName)}`, fix: `use ${quoteInFull(exported.ownName)} from ${quoteInFull(written)}`,
    })));
}

function mayBring(imported: readonly string[], names: readonly string[]): boolean {
  return [...names, NAMESPACE, ALL_BUT_DEFAULT].some((name) => imported.includes(name));
}

function missingExport(rule: Rule, { file, name, line }: LinkBoundary, kind: string): Problem {
  const message = `boundary ${quote(file)} has no exported ${kind} ${quote(name)}`;
  return { status: "broken link", rule: rule.id, file: RULES_FILE, line, message, fix: "export it from the file or correct the link" };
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
