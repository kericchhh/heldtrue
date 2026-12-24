import { realpathSync } from "node:fs";
import { checkFile, readScope } from "./imports.ts";
import type { Scope } from "./imports.ts";
import { checkDerived, checkOwners } from "./links.ts";
import type { LinkedRule } from "./links.ts";
import type { Producer } from "../evidence.ts";
import { openCompiler } from "../compiler/compiler.ts";
import type { Compiler } from "../compiler/compiler.ts";
import { findFiles, readIgnored } from "./entries.ts";
import { isCode, openModules } from "./modules.ts";
import type { Project } from "./modules.ts";
import { openPackages } from "../shared/packages.ts";
import type { Problem } from "../shared/problem.ts";
import type { Rule } from "../rules/rules.ts";

type Attempt = (rules: readonly Rule[], find: () => readonly Problem[]) => void;

interface Boundaries {
  readonly scopes: readonly Scope[];
  readonly owned: readonly LinkedRule[];
  readonly derived: readonly LinkedRule[];
}

export const checkBoundaries: Producer = (context) => Promise.resolve(findBoundaryProblems(context));

export function findBoundaryProblems(
  { root: givenRoot, rules, fail }: Parameters<Producer>[0],
  installedIn = givenRoot,
): readonly Problem[] {
  const root = realpathSync.native(givenRoot);
  const packages = openPackages(root);
  const problems: Problem[] = [];
  const attempt: Attempt = (attempted, find) => {
    try {
      problems.push(...find());
    } catch (cause) {
      for (const rule of attempted) fail(rule, cause);
    }
  };

  const scopes: Scope[] = [];
  const links: LinkedRule[] = [];
  for (const rule of rules) {
    const { boundary } = rule;
    if (boundary === undefined) continue;
    if ("file" in boundary) links.push({ rule, link: boundary });
    else {
      attempt([rule], () => {
        const { scope, problems: found } = readScope(root, rule, boundary, packages);
        if (scope.from.length > 0) scopes.push(scope);
        return found;
      });
    }
  }
  if (scopes.length + links.length === 0) return problems;

  const owned = links.filter(({ link }) => link.key === "owner");
  const derived = links.filter(({ link }) => link.key === "derived");
  let compiler: Compiler | undefined;
  try {
    compiler = openCompiler(root);
    const modules = openModules({ root, installedIn: realpathSync.native(installedIn), compiler, packages });
    checkAll({ root, compiler, modules }, { scopes, owned, derived }, attempt);
  } catch (cause) {
    for (const { rule } of [...scopes, ...owned, ...derived]) fail(rule, cause);
  } finally {
    compiler?.close();
  }
  return problems;
}

function checkAll(project: Project, { scopes, owned, derived }: Boundaries, attempt: Attempt): void {
  for (const scope of scopes) {
    for (const file of scope.from) attempt([scope.rule], () => checkFile(project, file, scope));
  }
  if (owned.length + derived.length === 0) return;
  const isIgnored = readIgnored(project.root);
  const files = [...(findFiles(project.root, ".") ?? [])].filter((file) => isCode(file) && !isIgnored(file));
  if (owned.length > 0) {
    attempt(
      owned.map(({ rule }) => rule),
      () => checkOwners(project, files, owned),
    );
  }
  for (const linked of derived) attempt([linked.rule], () => checkDerived(project, files, linked));
}
